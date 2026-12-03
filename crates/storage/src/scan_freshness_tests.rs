use super::*;

#[tokio::test]
async fn limited_scan_freshness_expiry_conflicts_errors_and_pruning_are_independent() {
    let (_dir, store, _, a, _) = fixture().await;
    store
        .upsert_message(&a, message(&a, "preserve"))
        .await
        .unwrap();
    store.seed_inbox_memberships(&a).await.unwrap();
    let (generation, _) = store.scan_state(&a, "INBOX").await.unwrap().unwrap();
    let mut page = SearchPage {
        rows: vec![],
        continuation: Some("next".into()),
        coverage: vec![AccountCoverage {
            account_id: a.id().into(),
            folder_ids: vec!["INBOX".into()],
            state: CoverageState::Partial,
            error: None,
            inbox: None,
        }],
        classification: ClassificationCoverage {
            classified: 0,
            total: 0,
        },
        pending: false,
        counts_exact: false,
        cache_preview: None,
        index_page: None,
        search: None,
        supplement: None,
    };
    store
        .record_scan(&a, "INBOX", generation, &page)
        .await
        .unwrap();
    let initial = store.inbox_coverage(&a).await.unwrap().inbox.unwrap();
    assert!(initial.refreshing && initial.last_scanned_at.is_none());
    page.continuation = None;
    store
        .record_scan(&a, "INBOX", generation, &page)
        .await
        .unwrap();
    let terminal = store.inbox_coverage(&a).await.unwrap();
    assert_eq!(terminal.state, CoverageState::Partial);
    assert!(!terminal.inbox.as_ref().unwrap().refreshing);
    assert!(terminal.inbox.as_ref().unwrap().last_scanned_at.is_some());
    // Replayed terminal commits cannot extend cooldown or prune retained rows.
    assert!(matches!(
        store.record_scan(&a, "INBOX", generation, &page).await,
        Err(Error::Conflict)
    ));
    let db = store.db(&a).await.unwrap();
    let completed: Option<i64> =
        sqlx::query_scalar("SELECT completed_at FROM folder_scans WHERE folder='INBOX'")
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(completed, None);
    assert_eq!(store.inbox_rows(&a, None, None).await.unwrap().len(), 1);
    store
        .inbox_scan_result(&a, Some("provider_unavailable"))
        .await
        .unwrap();
    let error = store.inbox_coverage(&a).await.unwrap();
    assert_eq!(error.state, CoverageState::Error);
    assert_eq!(error.inbox, terminal.inbox);
    store.inbox_scan_result(&a, None).await.unwrap();
    sqlx::query("UPDATE folder_scans SET last_scanned_at=last_scanned_at-301 WHERE folder='INBOX'")
        .execute(&db)
        .await
        .unwrap();
    let (left, right) = tokio::join!(store.scan_state(&a, "INBOX"), store.scan_state(&a, "INBOX"));
    let next = left.unwrap().unwrap();
    assert_eq!(right.unwrap().unwrap(), next);
    assert_eq!(next.0, generation + 1);
    assert_eq!(next.1, None);
    let routine = store.inbox_coverage(&a).await.unwrap().inbox.unwrap();
    assert!(routine.refreshing && routine.last_scanned_at.is_some());
    assert!(matches!(
        store.record_scan(&a, "INBOX", generation, &page).await,
        Err(Error::Conflict)
    ));
    // A later genuinely complete generation may reconcile; cooldown still holds.
    page.coverage[0].state = CoverageState::Complete;
    store.record_scan(&a, "INBOX", next.0, &page).await.unwrap();
    assert_eq!(
        store.inbox_coverage(&a).await.unwrap().state,
        CoverageState::Complete
    );
    assert!(store.inbox_rows(&a, None, None).await.unwrap().is_empty());
    assert!(store.scan_state(&a, "INBOX").await.unwrap().is_none());
}

#[tokio::test]
async fn arrival_health_is_persistent_and_independent_from_history_coverage() {
    let (dir, store, user, a, _) = fixture().await;
    store.scan_state(&a, "INBOX").await.unwrap();
    let at = chrono::Utc::now().timestamp();
    let repo = store.account_repository(&a).await.unwrap();
    // Legacy timestamps/error may have come from history and must not become
    // authoritative freshness or cause a false warning on upgrade.
    repo.put_provider_document("inbox:last-success", &at.to_string())
        .await
        .unwrap();
    store
        .inbox_scan_result(&a, Some("provider_unavailable"))
        .await
        .unwrap();
    let old = store.inbox_coverage(&a).await.unwrap();
    assert_eq!(old.state, CoverageState::Error);
    let old = old.inbox.unwrap();
    assert!(!old.stale);
    assert_eq!(old.last_successful_sync_at, None);

    repo.inbox_arrival_result(true, at - 300).await.unwrap();
    let head = store.inbox_coverage(&a).await.unwrap();
    assert_eq!(
        head.state,
        CoverageState::Error,
        "head does not repair history"
    );
    let head = head.inbox.unwrap();
    assert!(!head.stale);
    assert_eq!(head.last_successful_sync_at, Some(at - 300));

    repo.inbox_arrival_result(false, at).await.unwrap();
    assert!(!store.inbox_coverage(&a).await.unwrap().inbox.unwrap().stale);
    repo.inbox_arrival_result(true, at - 300).await.unwrap();
    repo.inbox_arrival_result(false, at - 200).await.unwrap();
    repo.inbox_arrival_result(false, at).await.unwrap();
    store.inbox_scan_result(&a, None).await.unwrap();
    let reopened = Store::open(dir.path(), [31; 32]).await.unwrap();
    let account = reopened.authorize(&user, a.id()).await.unwrap();
    let outage = reopened.inbox_coverage(&account).await.unwrap();
    assert_eq!(outage.state, CoverageState::Pending);
    let outage = outage.inbox.unwrap();
    assert!(outage.stale, "history success can't hide an arrival outage");
    assert_eq!(outage.last_successful_sync_at, Some(at - 300));

    reopened.inbox_arrival_result(&account, true).await.unwrap();
    let recovered = reopened
        .inbox_coverage(&account)
        .await
        .unwrap()
        .inbox
        .unwrap();
    assert!(!recovered.stale);
    assert!(recovered.last_successful_sync_at.unwrap() >= at);
}
