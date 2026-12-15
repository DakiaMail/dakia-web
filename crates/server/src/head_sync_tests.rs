use super::*;

#[tokio::test]
async fn routine_polling_yields_to_idle_hints_and_explicit_refresh_without_replaying_history() {
    let (_dir, app, user, a, provider) = paged(true).await;
    provider.heads.store(true, Ordering::SeqCst);
    assert!(app.mail.check_head(&app.store, &a, "INBOX").await.unwrap());
    let ten_seconds_ago = (chrono::Utc::now().timestamp() - 10).to_string();
    app.store
        .put_provider_document(&a, "sync:head-at:INBOX", &ten_seconds_ago)
        .await
        .unwrap();
    for _ in 0..20 {
        assert!(!app.mail.poll_head(&app.store, &a, "INBOX").await.unwrap());
        assert!(!app.mail.sync_active(&a).await);
    }
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 1);
    // IDLE and manual refresh retain the short debounce, even while ordinary
    // polling is cooling down. They do not reset the historical continuation.
    let history = app.store.scan_state(&a, "INBOX").await.unwrap();
    search(
        &app,
        &user,
        serde_json::json!({"q":"folder:INBOX", "accounts":a.id(), "refresh":true}),
    )
    .await
    .unwrap();
    wait_refresh(&app, &a).await;
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 2);
    assert_eq!(app.store.scan_state(&a, "INBOX").await.unwrap(), history);
    app.store
        .put_provider_document(&a, "sync:head-at:INBOX", "0")
        .await
        .unwrap();
    assert!(app.mail.poll_head(&app.store, &a, "INBOX").await.unwrap());
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn sync_activity_is_account_local_transient_and_not_coverage() {
    let (_dir, app, user, a, provider) = paged(true).await;
    let other = app
        .store
        .accounts(&user)
        .await
        .unwrap()
        .into_iter()
        .find(|b| b.id != a.id())
        .unwrap();
    let other = app.store.authorize(&user, &other.id).await.unwrap();
    assert!(!app.mail.sync_active(&a).await);
    assert!(!app.mail.sync_active(&other).await);
    assert_eq!(provider.base.scans.load(Ordering::SeqCst), 0);
    let lane = app.mail.sync_lane(&a).await;
    let idle_guard = lane.lock().await;
    assert!(
        !app.mail.sync_active(&a).await,
        "scheduler bookkeeping is not provider activity"
    );
    drop(idle_guard);
    let guard = app.mail.begin_sync(&a).await;
    assert!(app.mail.sync_active(&a).await);
    assert!(!app.mail.sync_active(&other).await);
    drop(guard);
    assert!(!app.mail.sync_active(&a).await);
    // Real failed provider turn releases activity despite unfinished coverage.
    provider.base.fail.store(true, Ordering::SeqCst);
    crate::sync::tick(&app, &a).await.unwrap();
    assert!(!app.mail.sync_active(&a).await);
    assert_ne!(
        app.store.inbox_coverage(&a).await.unwrap().state,
        CoverageState::Complete
    );
    let runtime = app.mail.clone();
    let account = a.clone();
    let task = tokio::spawn(async move {
        let _guard = runtime.begin_sync(&account).await;
        std::future::pending::<()>().await;
    });
    tokio::task::yield_now().await;
    assert!(app.mail.sync_active(&a).await);
    task.abort();
    let _ = task.await;
    assert!(!app.mail.sync_active(&a).await);
}

#[tokio::test]
async fn idle_supervisor_drives_durable_heads_and_stops_when_account_is_revoked() {
    let (_dir, app, _, a, provider) = paged(true).await;
    provider.heads.store(true, Ordering::SeqCst);
    let listener = tokio::spawn(crate::idle::run(app.clone()));
    tokio::time::timeout(Duration::from_secs(15), async {
        while provider.head_calls.load(Ordering::SeqCst) < 2 {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(app.store.inbox_rows(&a, None, None).await.unwrap().len(), 1);
    assert!(
        app.store.next_push(&a).await.unwrap().is_none(),
        "hints alone and bootstrap never notify"
    );
    assert!(app
        .store
        .provider_document(&a, "sync:head:INBOX")
        .await
        .unwrap()
        .is_some());
    app.store
        .account_state(&a, dakia_domain::AccountState::Reconnect)
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(6)).await;
    let before = provider.head_calls.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(6)).await;
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), before);
    listener.abort();
    let _ = listener.await;
}

#[tokio::test]
async fn independent_heads_arrive_during_history_and_continue_after_limited_cooldown_without_pruning(
) {
    let (_dir, app, user, a, provider) = paged(true).await;
    provider.heads.store(true, Ordering::SeqCst);
    crate::sync::tick(&app, &a).await.unwrap(); // Sent head
    crate::sync::tick(&app, &a).await.unwrap(); // historical INBOX
    let before = app.store.scan_state(&a, "INBOX").await.unwrap();
    crate::sync::tick(&app, &a).await.unwrap(); // Archive
    crate::sync::tick(&app, &a).await.unwrap(); // independent INBOX head
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 2);
    assert_eq!(app.store.scan_state(&a, "INBOX").await.unwrap(), before);
    assert_eq!(app.store.inbox_rows(&a, None, None).await.unwrap().len(), 1);
    let req = serde_json::json!({"q":"folder:INBOX","accounts":a.id()});
    let result = search(&app, &user, req).await.unwrap();
    assert_eq!(result.rows.len(), 1);
    wait_refresh(&app, &a).await;
    // Force only the test clock budget due, not provider or snapshot state.
    for _ in 0..30 {
        app.store
            .put_provider_document(&a, "sync:head-at:INBOX", "0")
            .await
            .unwrap();
        crate::sync::tick(&app, &a).await.unwrap();
    }
    let visits = provider.visited.lock().await.clone();
    for folder in ["INBOX", "Archive", "Sent"] {
        assert_eq!(
            visits.iter().filter(|(f, _)| f == folder).count(),
            3,
            "{folder}"
        );
        assert!(app.store.scan_state(&a, folder).await.unwrap().is_none());
    }
    assert!(
        provider.head_calls.load(Ordering::SeqCst) > 3,
        "head checks continue while historical scan cools down"
    );
    assert_eq!(app.store.inbox_rows(&a, None, None).await.unwrap().len(), 1);
    assert_eq!(
        app.store.inbox_coverage(&a).await.unwrap().state,
        CoverageState::Partial
    );
    assert_eq!(provider.maximum.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn request_heads_serialize_preserve_history_and_failures_never_advance_checkpoint() {
    let (_dir, app, user, a, provider) = paged(true).await;
    provider.heads.store(true, Ordering::SeqCst);
    crate::sync::tick(&app, &a).await.unwrap();
    crate::sync::tick(&app, &a).await.unwrap();
    let before = app.store.scan_state(&a, "INBOX").await.unwrap();
    let req = serde_json::json!({"q":"folder:INBOX","accounts":a.id()});
    let left = search(&app, &user, req.clone());
    let right = search(&app, &user, req.clone());
    let (l, r) = tokio::join!(left, right);
    assert!(l.is_ok() && r.is_ok());
    wait_refresh(&app, &a).await;
    assert_eq!(app.store.scan_state(&a, "INBOX").await.unwrap(), before);
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 2);
    let checkpoint = app
        .store
        .provider_document(&a, "sync:head:INBOX")
        .await
        .unwrap();
    provider.base.fail.store(true, Ordering::SeqCst);
    app.store
        .put_provider_document(&a, "sync:head-at:INBOX", "0")
        .await
        .unwrap();
    let lane = app.mail.sync_lane(&a).await;
    let _guard = lane.lock().await;
    assert!(app.mail.check_head(&app.store, &a, "INBOX").await.is_err());
    assert_eq!(
        app.store
            .provider_document(&a, "sync:head:INBOX")
            .await
            .unwrap(),
        checkpoint
    );
    assert_eq!(app.store.scan_state(&a, "INBOX").await.unwrap(), before);
    assert!(
        !app.mail.check_head(&app.store, &a, "INBOX").await.unwrap(),
        "failure also consumes polling budget"
    );
    let accounts = app.store.accounts(&user).await.unwrap();
    let other = accounts.iter().find(|b| b.id != a.id()).unwrap();
    let other = app.store.authorize(&user, &other.id).await.unwrap();
    assert!(app
        .store
        .provider_document(&other, "sync:head:INBOX")
        .await
        .unwrap()
        .is_none());
    assert_eq!(provider.maximum.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn historical_200_page_is_ingested_end_to_end_without_changing_ui_page_size() {
    let (_dir, app, _, a, _) = setup(200, 0).await;
    let page = app
        .mail
        .snapshot_page(&app.store, &a, "INBOX", None)
        .await
        .unwrap();
    assert_eq!(page.rows.len(), 200);
    assert_eq!(app.store.catalogue(&a).await.unwrap().len(), 200);
}

#[tokio::test]
async fn sent_is_read_locally_and_new_arrivals_do_not_wait_for_history() {
    let (_dir, app, user, a, provider) = paged(false).await;
    provider.heads.store(true, Ordering::SeqCst);
    let req = serde_json::json!({"q":"folder:Sent","accounts":a.id(),"cache_first":true});

    assert!(crate::sync::tick(&app, &a).await.unwrap());
    assert!(
        provider.visited.lock().await.is_empty(),
        "Sent is seeded before any historical page"
    );
    let first = search(&app, &user, req.clone()).await.unwrap();
    assert_eq!(first.rows.len(), 1);
    assert!(first.pending);
    assert!(first.cache_preview.is_none());
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 1);

    crate::sync::tick(&app, &a).await.unwrap(); // INBOX history
    crate::sync::tick(&app, &a).await.unwrap(); // Archive history
    crate::sync::tick(&app, &a).await.unwrap(); // INBOX head
    crate::sync::tick(&app, &a).await.unwrap(); // Sent history
    let history = app.store.scan_state(&a, "Sent").await.unwrap().unwrap();
    assert!(history.1.is_some());

    // The same wake-up the filing executor records after APPEND.
    provider.arrival_uid.store(1, Ordering::SeqCst);
    app.store
        .put_provider_document(&a, "sync:head-at:Sent", "0")
        .await
        .unwrap();
    assert!(crate::sync::tick(&app, &a).await.unwrap());
    assert_eq!(
        app.store.scan_state(&a, "Sent").await.unwrap(),
        Some(history)
    );

    provider.base.fail.store(true, Ordering::SeqCst);
    let saved = search(&app, &user, req).await.unwrap();
    assert_eq!(saved.rows.len(), 2);
    assert_ne!(saved.rows[0].id, first.rows[0].id);
    assert_eq!(saved.rows[1].id, first.rows[0].id);
    assert_eq!(provider.head_calls.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn sent_maintains_strict_reverse_chronological_order_across_accounts_and_pages_regardless_of_indexing(
) {
    let (_dir, app, user, a, provider_a) = paged(false).await;
    let input = app.store.credential(&a).await.unwrap();
    let second = app.store.connect(&user, &input).await.unwrap();
    let b = app.store.authorize(&user, &second.id).await.unwrap();
    provider_a.base.fail.store(true, Ordering::SeqCst);
    app.store
        .put_provider_document(
            &a,
            "probe",
            &serde_json::to_string(&p::Probe {
                capabilities: vec![],
                folders: vec![
                    p::Folder {
                        name: "INBOX".into(),
                        selectable: true,
                        attributes: vec![],
                    },
                    p::Folder {
                        name: "Sent".into(),
                        selectable: true,
                        attributes: vec!["\\Sent".into()],
                    },
                ],
                full_search_coverage: true,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    app.store
        .put_provider_document(
            &b,
            "probe",
            &serde_json::to_string(&p::Probe {
                capabilities: vec![],
                folders: vec![
                    p::Folder {
                        name: "INBOX".into(),
                        selectable: true,
                        attributes: vec![],
                    },
                    p::Folder {
                        name: "[Gmail]/Sent Mail".into(),
                        selectable: true,
                        attributes: vec!["\\Sent".into()],
                    },
                ],
                full_search_coverage: true,
            })
            .unwrap(),
        )
        .await
        .unwrap();

    // Account A has 65 Sent messages spanning Nov 2026; Account B has 30 Sent
    // messages interleaved in Nov 2026 plus older 2025/2024 messages and ties.
    let make_sent = |account: &dakia_storage::AuthorizedAccount,
                     folder: &str,
                     id: &str,
                     received_at: String|
     -> Message {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "account_id": account.id(),
            "thread_id": id,
            "provider_id": format!("stable:{id}"),
            "folder_ids": [folder],
            "sender": {"email": "me@example.invalid", "name": "Me"},
            "to": [{"email": "them@example.invalid", "name": "Them"}],
            "subject": id,
            "preview": "",
            "received_at": received_at,
            "unread": false,
            "starred": false,
            "category": null,
            "category_status": "pending",
            "revision": 0
        }))
        .unwrap()
    };
    let mut a_rows = Vec::new();
    for i in 0..65usize {
        let day = 1 + (i % 27);
        let hour = i / 27;
        let received_at = format!("2026-11-{day:02}T{hour:02}:{:02}:00.000Z", i % 60);
        let msg = app
            .store
            .upsert_message(&a, make_sent(&a, "Sent", &format!("a-{i:03}"), received_at))
            .await
            .unwrap();
        a_rows.push(msg);
    }
    let mut b_rows = Vec::new();
    for i in 0..30usize {
        let received_at = if i < 10 {
            // Interleaved with Account A, including exact timestamp ties on i=0..3.
            let day = 1 + (i % 27);
            let hour = i / 27;
            format!("2026-11-{day:02}T{hour:02}:{:02}:00.000Z", i % 60)
        } else if i < 20 {
            format!("2025-12-{:02}T09:00:00.000Z", 1 + (i % 28))
        } else {
            format!("2024-06-{:02}T08:00:00.000Z", 1 + (i % 28))
        };
        let msg = app
            .store
            .upsert_message(
                &b,
                make_sent(&b, "[Gmail]/Sent Mail", &format!("b-{i:03}"), received_at),
            )
            .await
            .unwrap();
        b_rows.push(msg);
    }

    let collect_all = |q: &'static str, expect_pending: bool| {
        let app = app.clone();
        let user = user.clone();
        let accounts = format!("{},{}", a.id(), b.id());
        async move {
            let mut req = serde_json::json!({
                "q": q,
                "accounts": accounts,
                "cache_first": true
            });
            let mut all = Vec::new();
            let mut pages = 0usize;
            loop {
                let page = search(&app, &user, req.clone()).await.unwrap();
                pages += 1;
                assert!(page.rows.len() <= 50, "page {pages} exceeded 50 rows");
                assert_eq!(page.pending, expect_pending);
                assert!(page.cache_preview.is_none());
                all.extend(page.rows);
                match page.continuation {
                    Some(token) => req["continuation"] = token.into(),
                    None => break,
                }
            }
            assert_eq!(pages, 2);
            all
        }
    };

    // 1. Indexing incomplete (no completed folder scans, search_dirty pending).
    let incomplete = collect_all("folder:Sent", true).await;
    assert_eq!(incomplete.len(), 95);
    let mut seen = std::collections::BTreeSet::new();
    for m in &incomplete {
        assert!(seen.insert((m.account_id.clone(), m.id.clone())));
    }
    for pair in incomplete.windows(2) {
        let left = (
            pair[0].received_at.as_str(),
            std::cmp::Reverse(pair[0].account_id.as_str()),
            pair[0].id.as_str(),
        );
        let right = (
            pair[1].received_at.as_str(),
            std::cmp::Reverse(pair[1].account_id.as_str()),
            pair[1].id.as_str(),
        );
        assert!(left > right, "out of order across pages: {left:?} <= {right:?}");
    }
    // Quoted folder filter takes the same fast ordered local path.
    let quoted = collect_all(r#"folder:"Sent""#, true).await;
    assert_eq!(
        quoted
            .iter()
            .map(|m| (&m.account_id, &m.id))
            .collect::<Vec<_>>(),
        incomplete
            .iter()
            .map(|m| (&m.account_id, &m.id))
            .collect::<Vec<_>>()
    );

    // 2. Mark Sent scans complete and verify identical strict order with pending=false.
    for (scope, folder, observed) in [(&a, "Sent", a_rows), (&b, "[Gmail]/Sent Mail", b_rows)] {
        let (gen, _) = app.store.scan_state(scope, folder).await.unwrap().unwrap();
        let total = observed.len() as u32;
        app.store
            .record_scan(
                scope,
                folder,
                gen,
                &SearchPage {
                    rows: observed,
                    continuation: None,
                    coverage: vec![AccountCoverage {
                        account_id: scope.id().into(),
                        folder_ids: vec![folder.into()],
                        state: CoverageState::Complete,
                        error: None,
                        inbox: None,
                    }],
                    classification: ClassificationCoverage {
                        classified: 0,
                        total,
                    },
                    pending: false,
                    counts_exact: false,
                    cache_preview: None,
                    index_page: None,
                    search: None,
                    supplement: None,
                },
            )
            .await
            .unwrap();
    }
    let complete = collect_all("folder:Sent", false).await;
    assert_eq!(
        complete
            .iter()
            .map(|m| (&m.account_id, &m.id))
            .collect::<Vec<_>>(),
        incomplete
            .iter()
            .map(|m| (&m.account_id, &m.id))
            .collect::<Vec<_>>()
    );
    assert_eq!(provider_a.head_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn empty_sent_polls_back_off_and_filing_wakes_immediately() {
    let (_dir, app, _, a, provider) = paged(true).await;
    provider.heads.store(true, Ordering::SeqCst);
    assert!(app.mail.poll_head(&app.store, &a, "Sent").await.unwrap());
    for seconds in [15, 30, 60, 120, 120] {
        let age = |seconds: i64| (chrono::Utc::now().timestamp() - seconds).to_string();
        app.store
            .put_provider_document(&a, "sync:head-at:Sent", &age(seconds - 5))
            .await
            .unwrap();
        assert!(!app.mail.poll_head(&app.store, &a, "Sent").await.unwrap());
        app.store
            .put_provider_document(&a, "sync:head-at:Sent", &age(seconds + 1))
            .await
            .unwrap();
        assert!(app.mail.poll_head(&app.store, &a, "Sent").await.unwrap());
    }
    provider.arrival_uid.store(1, Ordering::SeqCst);
    app.store
        .put_provider_document(&a, "sync:head-at:Sent", "0")
        .await
        .unwrap();
    assert!(app.mail.poll_head(&app.store, &a, "Sent").await.unwrap());
    assert_eq!(
        app.store
            .folder_rows(&a, &["Sent".into()], None)
            .await
            .unwrap()
            .len(),
        2
    );
}

#[tokio::test]
async fn only_explicit_refresh_shows_account_progress() {
    let (_dir, app, _, a, provider) = paged(true).await;
    provider.heads.store(true, Ordering::SeqCst);
    for explicit in [false, true] {
        let lane = app.mail.reconciliation_lane(&a).await;
        let commit = lane.lock().await;
        app.store
            .put_provider_document(&a, "sync:head-at:INBOX", "0")
            .await
            .unwrap();
        let before = provider.head_calls.load(Ordering::SeqCst);
        app.mail.refresh_inbox(&app.store, &a, explicit).await;
        tokio::time::timeout(Duration::from_secs(2), async {
            while provider.head_calls.load(Ordering::SeqCst) == before {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(app.mail.sync_active(&a).await, explicit);
        drop(commit);
        wait_refresh(&app, &a).await;
        assert!(!app.mail.sync_active(&a).await);
        if !explicit {
            tokio::time::sleep(Duration::from_millis(5050)).await;
        }
    }
}
