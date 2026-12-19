//! Exercise the saved inbox/search entry point with synthetic provider work.
use super::*;

#[tokio::test]
async fn arrivals_bypass_body_backfill_admission_and_coalesce_while_saved_inbox_is_immediate() {
    let (_dir, app, user, a, provider) = paged(true).await;
    provider.heads.store(true, Ordering::SeqCst);
    let lane = app.mail.sync_lane(&a).await;
    let backfill = lane.lock().await;
    use axum::{
        body::{to_bytes, Body},
        http::Request,
    };
    use sha2::{Digest, Sha256};
    use tower::ServiceExt;
    sqlx::query("INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES(?,?,?,?)")
        .bind(URL_SAFE_NO_PAD.encode(Sha256::digest(b"refresh-fixture")))
        .bind(&user)
        .bind("synthetic")
        .bind(4102444800_i64)
        .execute(app.store.sqlite_control_for_test())
        .await
        .unwrap();
    let router = crate::router(app.clone());
    let path = format!(
        "/api/search?q=folder%3AINBOX&accounts={}&refresh=true",
        a.id()
    );
    let read = || {
        let (router, path) = (router.clone(), path.clone());
        async move {
            let response = router
                .oneshot(
                    Request::builder()
                        .uri(path)
                        .header("cookie", "__Host-dakia=refresh-fixture")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            serde_json::from_slice::<SearchPage>(
                &to_bytes(response.into_body(), 1024 * 1024).await.unwrap(),
            )
            .unwrap()
        }
    };
    for _ in 0..20 {
        tokio::time::timeout(Duration::from_millis(250), read())
            .await
            .unwrap();
    }
    tokio::time::timeout(Duration::from_secs(1), wait_refresh(&app, &a))
        .await
        .unwrap();
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 1);
    let saved = read().await;
    assert_eq!(saved.rows.len(), 1);
    assert!(saved.coverage[0]
        .inbox
        .as_ref()
        .unwrap()
        .last_successful_sync_at
        .is_some());
    assert!(
        provider.visited.lock().await.is_empty(),
        "arrival reads never replay history"
    );
    drop(backfill);
}

#[tokio::test]
async fn stale_historical_page_cannot_undo_archive_and_new_mail_commits_during_slow_backfill() {
    let (_dir, app, user, a, provider) = paged(true).await;
    provider.cold_rows.store(1, Ordering::SeqCst);
    let initial = app
        .mail
        .snapshot_page(&app.store, &a, "INBOX", None)
        .await
        .unwrap();
    let old = initial.rows[0].clone();
    let (generation, _) = app.store.scan_state(&a, "INBOX").await.unwrap().unwrap();
    provider.delay_ms.store(600, Ordering::SeqCst);
    let historical = tokio::spawn({
        let (app, a) = (app.clone(), a.clone());
        async move {
            app.mail
                .record_snapshot_page(&app.store, &a, "INBOX", generation, None)
                .await
        }
    });
    tokio::time::timeout(Duration::from_secs(1), async {
        while provider.visited.lock().await.len() < 2 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    app.store
        .operation(
            &a,
            Operation {
                id: "fixture-archive".into(),
                account_id: a.id().into(),
                target_id: old.id.clone(),
                expected_revision: old.revision,
                change: Change::Archive,
                status: OperationStatus::Pending,
                revision: 0,
            },
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_millis(250), crate::mutations::tick(&app, &a))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(provider.mutations.load(Ordering::SeqCst), 1);
    assert!(!app
        .store
        .message(&a, &old.id)
        .await
        .unwrap()
        .folder_ids
        .contains(&"INBOX".into()));
    provider.heads.store(true, Ordering::SeqCst);
    tokio::time::timeout(
        Duration::from_millis(250),
        app.mail.check_head(&app.store, &a, "INBOX"),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(
        !historical.is_finished(),
        "new mail committed while history was still in flight"
    );
    assert!(
        historical.await.unwrap().is_err(),
        "stale page is rejected before ingestion or continuation commit"
    );
    assert_eq!(
        app.store.scan_state(&a, "INBOX").await.unwrap().unwrap().1,
        None
    );
    let saved = search(
        &app,
        &user,
        serde_json::json!({"q":"folder:INBOX","accounts":a.id()}),
    )
    .await
    .unwrap();
    assert!(saved.rows.iter().all(|row| row.id != old.id));
    assert!(saved.rows.iter().any(|row| row.subject == "New head"));
    assert_eq!(
        provider.mutations.load(Ordering::SeqCst),
        1,
        "read retries never replay the archive"
    );
}

#[tokio::test]
async fn transient_head_failures_back_off_per_account_and_recover_without_advancing_failed_watermarks(
) {
    let (_dir, app, _, a, provider) = paged(true).await;
    provider.heads.store(true, Ordering::SeqCst);
    provider.base.fail.store(true, Ordering::SeqCst);
    app.mail.refresh_inbox(&app.store, &a, false).await;
    wait_refresh(&app, &a).await;
    let retrying = app.store.inbox_coverage(&a).await.unwrap();
    // The head is now the only inbox refresh. Report failed coverage
    // immediately but preserve the stale threshold for user notifications.
    assert_eq!(retrying.state, CoverageState::Error);
    assert_eq!(retrying.error.as_deref(), Some("provider_unavailable"));
    assert!(retrying.inbox.as_ref().unwrap().last_scanned_at.is_none());
    assert!(
        !retrying.inbox.unwrap().stale,
        "one failed check stays quiet"
    );
    assert!(app
        .store
        .provider_document(&a, "inbox:arrival-health")
        .await
        .unwrap()
        .is_some());
    for _ in 0..20 {
        assert!(!app.mail.check_head(&app.store, &a, "INBOX").await.unwrap());
    }
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 1);
    assert!(app
        .store
        .provider_document(&a, "sync:head:INBOX")
        .await
        .unwrap()
        .is_none());
    provider.base.fail.store(false, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(5050)).await;
    app.mail.refresh_inbox(&app.store, &a, false).await;
    wait_refresh(&app, &a).await;
    let recovered = app.store.inbox_coverage(&a).await.unwrap().inbox.unwrap();
    assert!(!recovered.stale);
    assert!(
        recovered.last_successful_sync_at.is_some(),
        "retry does not wait for the ordinary 60-second poll"
    );
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 2);
    assert_eq!(app.store.inbox_rows(&a, None, None).await.unwrap().len(), 1);
}

#[tokio::test]
async fn idle_hint_waits_for_inflight_head_instead_of_waiting_for_poll_cadence() {
    let (_dir, app, _, a, provider) = paged(true).await;
    provider.heads.store(true, Ordering::SeqCst);
    let lane = app.mail.reconciliation_lane(&a).await;
    let commit = lane.lock().await;
    let first = tokio::spawn({
        let (app, a) = (app.clone(), a.clone());
        async move { app.mail.poll_head(&app.store, &a, "INBOX").await }
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        while provider.head_calls.load(Ordering::SeqCst) != 1 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let mut second = tokio::spawn({
        let (app, a) = (app.clone(), a.clone());
        async move { app.mail.check_head_from_idle(&app.store, &a, "INBOX").await }
    });
    assert!(tokio::time::timeout(Duration::from_millis(50), &mut second)
        .await
        .is_err());
    drop(commit);
    assert!(first.await.unwrap().unwrap());
    assert!(tokio::time::timeout(Duration::from_secs(2), second)
        .await
        .unwrap()
        .unwrap()
        .unwrap());
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn single_idle_hint_survives_a_superseded_head_while_history_is_busy() {
    let (_dir, app, _, a, provider) = paged(true).await;
    provider.heads.store(true, Ordering::SeqCst);
    assert!(app.mail.poll_head(&app.store, &a, "INBOX").await.unwrap());
    let mut previous = app
        .store
        .inbox_rows(&a, None, None)
        .await
        .unwrap()
        .remove(0);
    provider.arrival_uid.store(1, Ordering::SeqCst);
    let history = app.mail.sync_lane(&a).await;
    let _busy = history.lock().await;
    let lane = app.mail.reconciliation_lane(&a).await;
    let commit = lane.lock().await;
    let hint = app.mail.check_head_from_idle(&app.store, &a, "INBOX");
    let change = async {
        while provider.head_calls.load(Ordering::SeqCst) < 2 {
            tokio::task::yield_now().await;
        }
        previous.starred = !previous.starred;
        app.store.upsert_message(&a, previous).await.unwrap();
        drop(commit);
    };
    let (result, _) =
        tokio::time::timeout(Duration::from_secs(2), async { tokio::join!(hint, change) })
            .await
            .unwrap();
    assert!(result.unwrap());
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 3);
    assert_eq!(app.store.inbox_rows(&a, None, None).await.unwrap().len(), 2);
}
