use super::*;
use crate::sync::starred::tick;

struct Stars {
    account: String,
    gmail: bool,
    offline: AtomicBool,
    epoch: AtomicUsize,
    count: AtomicUsize,
    fetches: AtomicUsize,
    visits: Mutex<Vec<(String, u32)>>,
    primary: AtomicBool,
    primary_available: AtomicBool,
    primary_reads: Mutex<Vec<(String, usize)>>,
    explicitly_removed: AtomicUsize,
    verify_available: AtomicBool,
    verification_count: AtomicUsize,
}
#[async_trait]
impl p::MailProvider for Stars {
    fn account_id(&self) -> &str {
        &self.account
    }
    async fn probe(&self) -> p::Result<p::Probe> {
        unreachable!()
    }
    async fn scan(
        &self,
        folder: &str,
        query: &p::Search,
        token: Option<&p::PageToken>,
        limit: usize,
    ) -> p::Result<p::Page> {
        assert_eq!(query.starred, Some(true));
        assert_eq!(limit, 50);
        if self.offline.load(Ordering::SeqCst) {
            return Err(p::error(p::ErrorKind::Retryable, "private fixture error"));
        }
        let epoch = self.epoch.load(Ordering::SeqCst) as u32;
        if token.is_some_and(|t| t.uidvalidity != epoch) {
            return Err(p::error(p::ErrorKind::StaleReference, "fixture"));
        }
        let start = token.map_or(0, |t| t.before_uid);
        self.visits.lock().await.push((folder.into(), start));
        let count = self.count.load(Ordering::SeqCst) as u32;
        let end = (start + limit as u32).min(count);
        let rows = (start..end)
            .map(|i| {
                let reference = p::MessageRef {
                    graph_id: None,
                    account_id: self.account.clone(),
                    folder: folder.into(),
                    uidvalidity: epoch,
                    uid: i + 1,
                };
                let identity = if self.gmail {
                    p::Identity::Gmail {
                        account_id: self.account.clone(),
                        message_id: u64::from(i + 1),
                    }
                } else {
                    p::Identity::Imap(reference.clone())
                };
                p::Metadata {
                    reference,
                    identity,
                    gmail_thread_id: None,
                    labels: vec![],
                    seen: false,
                    starred: true,
                    size: MIME.len() as u32,
                    internal_date: "29-Oct-2026 00:00:00 +0000".into(),
                    headers: MIME.to_vec(),
                }
            })
            .collect();
        Ok(p::Page {
            rows,
            uidvalidity: epoch,
            full_coverage: !self.gmail,
            next: (end < count).then(|| p::PageToken {
                graph_next: None,
                account_id: self.account.clone(),
                folder: folder.into(),
                uidvalidity: epoch,
                upper_uid: count,
                before_uid: end,
                query: query.clone(),
                modseq: None,
            }),
        })
    }
    fn supports_gmail_starred(&self) -> bool {
        self.gmail && self.primary.load(Ordering::SeqCst)
    }
    async fn gmail_starred_page(
        &self,
        folder: &str,
        known_epoch: u32,
        known: &[u32],
    ) -> p::Result<Option<p::GmailStarredPage>> {
        if !self.primary_available.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let epoch = self.epoch.load(Ordering::SeqCst) as u32;
        let removed = self.explicitly_removed.load(Ordering::SeqCst) as u32;
        let count = self.count.load(Ordering::SeqCst) as u32;
        let uids: Vec<_> = (1..=count).filter(|uid| *uid != removed).collect();
        let rows: Vec<_> = uids
            .iter()
            .rev()
            .filter(|uid| known_epoch != epoch || known.binary_search(uid).is_err())
            .take(50)
            .map(|uid| self.star_metadata(folder, *uid, true))
            .collect();
        self.primary_reads
            .lock()
            .await
            .push((folder.into(), rows.len()));
        Ok(Some(p::GmailStarredPage {
            uidvalidity: epoch,
            uids,
            rows,
        }))
    }
    async fn resolve_gmail_message(
        &self,
        id: u64,
        folders: &[String],
    ) -> p::Result<Option<p::Metadata>> {
        self.verification_count.fetch_add(1, Ordering::SeqCst);
        if !self.verify_available.load(Ordering::SeqCst) {
            return Ok(None);
        }
        assert_eq!(folders[0], "[Gmail]/Kõik kirjad");
        let removed = self.explicitly_removed.load(Ordering::SeqCst) as u64;
        Ok(Some(self.star_metadata(
            &folders[0],
            id as u32,
            id != removed,
        )))
    }
    async fn search(
        &self,
        _: &str,
        _: &p::Search,
        _: Option<&p::PageToken>,
        _: usize,
    ) -> p::Result<p::Page> {
        unreachable!()
    }
    async fn fetch(&self, r: &p::MessageRef, _: u32) -> p::Result<Vec<u8>> {
        assert_eq!(r.account_id, self.account);
        self.fetches.fetch_add(1, Ordering::SeqCst);
        if self.offline.load(Ordering::SeqCst) {
            return Err(p::error(p::ErrorKind::Retryable, "private fixture error"));
        }
        Ok(MIME.to_vec())
    }
    async fn mutate(&self, _: &p::MessageRef, _: p::Mutation) -> p::Result<p::MutationResult> {
        panic!("precache must never mutate flags")
    }
    async fn wait_for_change(&self, _: &str, _: Duration) -> p::Result<bool> {
        unreachable!()
    }
    async fn submit(
        &self,
        _: &p::mime::PreparedMessage,
        _: &dyn p::SubmissionGate,
    ) -> p::SubmissionOutcome {
        panic!("no mail sends")
    }
    async fn reconcile_sent(&self, _: &str, _: &[u8]) -> p::Result<p::SentOutcome> {
        panic!("no filing")
    }
}
impl Stars {
    fn star_metadata(&self, folder: &str, uid: u32, starred: bool) -> p::Metadata {
        p::Metadata {
            reference: p::MessageRef {
                graph_id: None,
                account_id: self.account.clone(),
                folder: folder.into(),
                uidvalidity: self.epoch.load(Ordering::SeqCst) as u32,
                uid,
            },
            identity: p::Identity::Gmail {
                account_id: self.account.clone(),
                message_id: u64::from(uid),
            },
            gmail_thread_id: Some(u64::from(uid)),
            labels: vec!["Project A".into(), "Project B".into()],
            seen: false,
            starred,
            size: MIME.len() as u32,
            internal_date: "29-Oct-2026 00:00:00 +0000".into(),
            headers: MIME.to_vec(),
        }
    }
}
async fn install(
    app: &crate::App,
    a: &dakia_storage::AuthorizedAccount,
    gmail: bool,
    count: usize,
) -> Arc<Stars> {
    let provider = Arc::new(Stars {
        account: a.id().into(),
        gmail,
        offline: AtomicBool::new(false),
        epoch: AtomicUsize::new(1),
        count: AtomicUsize::new(count),
        fetches: AtomicUsize::new(0),
        visits: Mutex::default(),
        primary: AtomicBool::new(false),
        primary_available: AtomicBool::new(true),
        primary_reads: Mutex::default(),
        explicitly_removed: AtomicUsize::new(0),
        verify_available: AtomicBool::new(false),
        verification_count: AtomicUsize::new(0),
    });
    app.mail
        .providers
        .lock()
        .await
        .insert(a.id().into(), provider.clone());
    app.store.put_provider_document(a, "sync:folders", &serde_json::json!({"folders":[{"name":"INBOX","selectable":true,"attributes":[]},{"name":"Archive","selectable":true,"attributes":[]}],"index":0,"refreshed":0}).to_string()).await.unwrap();
    provider
}
async fn resume(app: &crate::App, a: &dakia_storage::AuthorizedAccount) {
    let raw = app
        .store
        .provider_document(a, "sync:starred")
        .await
        .unwrap()
        .unwrap();
    let mut state: serde_json::Value = serde_json::from_str(&raw).unwrap();
    state["body_due"] = 0.into();
    for scan in state["scans"].as_object_mut().unwrap().values_mut() {
        scan["due"] = 0.into();
    }
    app.store
        .put_provider_document(a, "sync:starred", &state.to_string())
        .await
        .unwrap();
}
async fn rows(app: &crate::App, a: &dakia_storage::AuthorizedAccount) -> Vec<Message> {
    let mut all = vec![];
    let mut after = String::new();
    loop {
        let page = app.store.starred_cache_rows(a, &after).await.unwrap();
        if page.is_empty() {
            return all;
        }
        after = page.last().unwrap().id.clone();
        all.extend(page);
    }
}
// Advance a completed body-pass cooldown without wall-clock sleeps or forcing
// provider scans to restart. New random IDs may precede the previous keyset.
async fn body_cycle(app: &crate::App, a: &dakia_storage::AuthorizedAccount) {
    let raw = app
        .store
        .provider_document(a, "sync:starred")
        .await
        .unwrap()
        .unwrap();
    let mut state: serde_json::Value = serde_json::from_str(&raw).unwrap();
    state["body_due"] = 0.into();
    state["body_after"] = "".into();
    app.store
        .put_provider_document(a, "sync:starred", &state.to_string())
        .await
        .unwrap();
    for _ in 0..60 {
        tick(app, a).await.unwrap();
    }
}
#[tokio::test]
async fn all_starred_pages_bodies_accounts_restart_and_offline_open() {
    let (_dir, mut app, user, a, _) = setup(0, 0).await;
    let input = app.store.credential(&a).await.unwrap();
    let b = app.store.connect(&user, &input).await.unwrap();
    let b = app.store.authorize(&user, &b.id).await.unwrap();
    let one = install(&app, &a, true, 73).await;
    let two = install(&app, &b, false, 53).await;
    for _ in 0..100 {
        for (a, p) in [(&a, &one), (&b, &two)] {
            let before = p.fetches.load(Ordering::SeqCst);
            tick(&app, a).await.unwrap();
            assert_eq!(p.fetches.load(Ordering::SeqCst), before);
        }
    }
    body_cycle(&app, &a).await;
    body_cycle(&app, &b).await;
    assert_eq!(one.visits.lock().await.len(), 4);
    assert_eq!(two.visits.lock().await.len(), 4);
    assert!(one.visits.lock().await.contains(&("Archive".into(), 50)));
    assert_eq!(rows(&app, &a).await.len(), 73); // Gmail stable IDs dedupe labels
    assert_eq!(rows(&app, &b).await.len(), 106); // IMAP identities remain folder-local
    for (account, provider) in [(&a, &one), (&b, &two)] {
        assert_eq!(provider.fetches.load(Ordering::SeqCst), 0);
        let m = rows(&app, account).await[0].clone();
        let c = app.mail.content(&app.store, account, &m.id).await.unwrap();
        assert_eq!(c.attachments.len(), 1);
    }
    assert_eq!(one.fetches.load(Ordering::SeqCst), 1);
    assert_eq!(two.fetches.load(Ordering::SeqCst), 1);
    one.offline.store(true, Ordering::SeqCst);
    two.offline.store(true, Ordering::SeqCst);
    // Restart runtime, reuse durable cursors and bodies rather than fetch again.
    app.mail = MailRuntime::default();
    app.mail
        .providers
        .lock()
        .await
        .insert(a.id().into(), one.clone());
    app.mail
        .providers
        .lock()
        .await
        .insert(b.id().into(), two.clone());
    for a in [&a, &b] {
        resume(&app, a).await;
        tick(&app, a).await.unwrap();
        for m in rows(&app, a).await.into_iter().take(1) {
            let c = app.mail.content(&app.store, a, &m.id).await.unwrap();
            assert_eq!(c.text.trim(), "Synthetic only");
            assert!(c.message.unread && c.message.starred);
            assert_eq!(c.attachments.len(), 1);
        }
        let state = app
            .store
            .provider_document(a, "sync:starred")
            .await
            .unwrap()
            .unwrap();
        assert!(state.contains("provider_unavailable"));
        assert!(!state.contains("private fixture"));
    }
    assert_eq!(one.fetches.load(Ordering::SeqCst), 1);
    assert_eq!(two.fetches.load(Ordering::SeqCst), 1);
    let id = rows(&app, &a).await[0].id.clone();
    assert!(app.store.cached_content(&b, &id).await.unwrap().is_none());
    // Real Starred navigation is local and paginates every cached account even
    // while the mail provider is offline. No private browser persistence added.
    let mut request =
        serde_json::json!({"q":"is:starred", "accounts":format!("{},{}",a.id(),b.id())});
    let mut seen = std::collections::BTreeSet::new();
    loop {
        let page = search(&app, &user, request.clone()).await.unwrap();
        assert!(page
            .coverage
            .iter()
            .all(|c| c.state == CoverageState::Error));
        for m in page.rows {
            assert!(seen.insert((m.account_id, m.id)));
        }
        match page.continuation {
            Some(token) => request["continuation"] = token.into(),
            None => break,
        }
    }
    assert_eq!(seen.len(), 179);
}

#[tokio::test]
async fn transitions_eviction_missing_blobs_and_epoch_invalidation() {
    let (dir, app, _, a, _) = setup(0, 0).await;
    let provider = install(&app, &a, false, 2).await;
    for _ in 0..5 {
        tick(&app, &a).await.unwrap();
    }
    let all = rows(&app, &a).await;
    body_cycle(&app, &a).await;
    assert_eq!(all.len(), 4);
    // Unstar applies immediately to the next body walk and cached flags.
    let mut unstar = all[0].clone();
    app.mail.content(&app.store, &a, &unstar.id).await.unwrap();
    unstar.starred = false;
    app.store.upsert_message(&a, unstar.clone()).await.unwrap();
    assert_eq!(rows(&app, &a).await.len(), 3);
    assert!(
        !app.store
            .cached_content(&a, &unstar.id)
            .await
            .unwrap()
            .unwrap()
            .message
            .starred
    );
    // Eviction is respected until an explicit open.
    app.store.evict_received(&a).await.unwrap();
    body_cycle(&app, &a).await;
    for m in rows(&app, &a).await {
        assert!(app.store.cached_content(&a, &m.id).await.unwrap().is_none());
        assert!(app.mail.content(&app.store, &a, &m.id).await.is_ok());
    }
    // Only the next explicit open repairs missing files.
    let cache = dir.path().join("cache").join(a.id());
    for file in std::fs::read_dir(cache).unwrap() {
        std::fs::remove_file(file.unwrap().path()).unwrap();
    }
    body_cycle(&app, &a).await;
    for m in rows(&app, &a).await {
        assert!(app.store.cached_content(&a, &m.id).await.unwrap().is_none());
        assert!(app.mail.content(&app.store, &a, &m.id).await.is_ok());
    }
    // UIDVALIDITY changes exclude obsolete generic IMAP identities from warming.
    app.store
        .put_provider_document(&a, "thread:epoch:INBOX", "2")
        .await
        .unwrap();
    assert!(rows(&app, &a)
        .await
        .iter()
        .all(|m| !m.folder_ids.contains(&"INBOX".into())));
    // Provider recovery and new stars are discovered by another full pagination pass.
    provider.count.store(3, Ordering::SeqCst);
    resume(&app, &a).await;
    for _ in 0..6 {
        tick(&app, &a).await.unwrap();
    }
    assert_eq!(rows(&app, &a).await.len(), 6);
    let before = provider.fetches.load(Ordering::SeqCst);
    body_cycle(&app, &a).await;
    assert_eq!(provider.fetches.load(Ordering::SeqCst), before);
}

#[tokio::test]
async fn old_snapshots_do_not_suppress_starred_checks_across_restart() {
    let (dir, mut app, _user, a, _) = setup(0, 0).await;
    let provider = install(&app, &a, false, 1).await;
    let db = sqlx::SqlitePool::connect(&format!(
        "sqlite://{}/accounts/{}.sqlite",
        dir.path().display(),
        a.id()
    ))
    .await
    .unwrap();
    for folder in ["INBOX", "Archive"] {
        let (generation, _) = app.store.scan_state(&a, folder).await.unwrap().unwrap();
        app.store
            .put_provider_document(&a, &format!("thread:epoch:{folder}"), "1")
            .await
            .unwrap();
        sqlx::query("UPDATE folder_scans SET completed_at=?,uidvalidity=1,coverage_limited=0 WHERE folder=?")
            .bind(chrono::Utc::now().timestamp()).bind(folder).execute(&db).await.unwrap();
        assert!(!app
            .store
            .verified_snapshot_current(&a, folder)
            .await
            .unwrap());
        app.store
            .confirm_unchanged_scan(&a, folder, generation)
            .await
            .unwrap();
        assert!(app
            .store
            .verified_snapshot_current(&a, folder)
            .await
            .unwrap());
    }
    // Each window permits one targeted FLAGGED page even with retained snapshots.
    for _ in 0..48 {
        tick(&app, &a).await.unwrap();
        resume(&app, &a).await;
    }
    assert_eq!(provider.visits.lock().await.len(), 48);
    app.mail = MailRuntime::default();
    app.mail
        .providers
        .lock()
        .await
        .insert(a.id().into(), provider.clone());
    tick(&app, &a).await.unwrap();
    assert_eq!(provider.visits.lock().await.len(), 49);
    app.store
        .put_provider_document(&a, "thread:epoch:INBOX", "2")
        .await
        .unwrap();
    assert!(!app
        .store
        .verified_snapshot_current(&a, "INBOX")
        .await
        .unwrap());
    provider.epoch.store(2, Ordering::SeqCst);
    resume(&app, &a).await;
    tick(&app, &a).await.unwrap();
    assert_eq!(provider.visits.lock().await.len(), 50);
    sqlx::query("UPDATE folder_scans SET coverage_limited=1 WHERE folder='Archive'")
        .execute(&db)
        .await
        .unwrap();
    assert!(!app
        .store
        .verified_snapshot_current(&a, "Archive")
        .await
        .unwrap());
    sqlx::query("UPDATE folder_scans SET coverage_limited=0 WHERE folder='Archive'")
        .execute(&db)
        .await
        .unwrap();
    let proof = app
        .store
        .provider_document(&a, "sync:verified:Archive")
        .await
        .unwrap()
        .unwrap();
    let mut expired: serde_json::Value = serde_json::from_str(&proof).unwrap();
    expired["verified_at"] = (chrono::Utc::now().timestamp() - 301).into();
    app.store
        .put_provider_document(&a, "sync:verified:Archive", &expired.to_string())
        .await
        .unwrap();
    assert!(!app
        .store
        .verified_snapshot_current(&a, "Archive")
        .await
        .unwrap());
    app.store
        .put_provider_document(&a, "sync:verified:Archive", &proof)
        .await
        .unwrap();
    app.store.reset_scan(&a, "Archive").await.unwrap();
    assert!(!app
        .store
        .verified_snapshot_current(&a, "Archive")
        .await
        .unwrap());
}

#[tokio::test]
async fn snoozed_navigation_is_local_even_when_empty_and_provider_is_offline() {
    let (_dir, app, user, a, _) = setup(0, 0).await;
    let provider = install(&app, &a, false, 0).await;
    provider.offline.store(true, Ordering::SeqCst);
    let mut request = serde_json::json!({"q":"is:snoozed", "accounts":a.id(), "cache_first":true});
    let page = search(&app, &user, request.clone()).await.unwrap();
    assert!(page.rows.is_empty());
    assert!(page.continuation.is_none());
    assert!(!page.pending);
    for i in 0..55 {
        let m: Message = serde_json::from_value(serde_json::json!({"id":format!("s{i:03}"),"account_id":a.id(),"thread_id":format!("t{i:03}"),"provider_id":"opaque","folder_ids":["Archive"],"sender":{"email":"fixture@example.invalid","name":null},"to":[],"subject":"Synthetic","preview":"","received_at":"2026-10-29T00:00:00.000Z","unread":true,"starred":false,"category":null,"category_status":"pending","revision":0})).unwrap();
        app.store.upsert_message(&a, m.clone()).await.unwrap();
        let revision = app.store.message(&a, &m.id).await.unwrap().revision;
        let result = app
            .store
            .operation(
                &a,
                Operation {
                    id: uuid::Uuid::new_v4().to_string(),
                    account_id: a.id().into(),
                    target_id: m.id,
                    expected_revision: revision,
                    change: Change::Snooze {
                        until: "2999-01-01T00:00:00.000Z".into(),
                    },
                    status: OperationStatus::Pending,
                    revision: 0,
                },
            )
            .await
            .unwrap();
        assert_eq!(result.status, OperationStatus::Applied);
    }
    let first = search(&app, &user, request.clone()).await.unwrap();
    assert_eq!(first.rows.len(), 50);
    assert!(first
        .coverage
        .iter()
        .all(|c| c.state == CoverageState::Complete));
    request["continuation"] = first.continuation.unwrap().into();
    let next = search(&app, &user, request).await.unwrap();
    assert_eq!(next.rows.len(), 5);
    assert!(next.continuation.is_none());
    assert!(next
        .rows
        .iter()
        .all(|m| !first.rows.iter().any(|old| old.id == m.id)));
    assert!(provider.visits.lock().await.is_empty());
    assert_eq!(provider.fetches.load(Ordering::SeqCst), 0);
}

async fn gmail_catalogue(
    app: &crate::App,
    a: &dakia_storage::AuthorizedAccount,
    duplicate_flagged: bool,
) {
    let mut folders = serde_json::json!([
        {"name":"INBOX","selectable":true,"attributes":[]},
        {"name":"Project A","selectable":true,"attributes":[]},
        {"name":"Project B","selectable":true,"attributes":[]},
        {"name":"[Gmail]/Kõik kirjad","selectable":true,"attributes":["All"]},
        {"name":"[Gmail]/Tärniga","selectable":true,"attributes":["\\fLaGgEd"]},
        {"name":"Not a mailbox","selectable":false,"attributes":["Flagged"]}
    ]);
    if duplicate_flagged {
        folders.as_array_mut().unwrap().push(serde_json::json!({
            "name":"Ambiguous mailbox","selectable":true,"attributes":["Flagged"]
        }));
    }
    app.store
        .put_provider_document(
            a,
            "sync:folders",
            &serde_json::json!({
                "folders":folders,"index":0,"refreshed":0
            })
            .to_string(),
        )
        .await
        .unwrap();
}

async fn set_gmail_timer(
    app: &crate::App,
    a: &dakia_storage::AuthorizedAccount,
    field: &str,
    value: serde_json::Value,
) {
    let raw = app
        .store
        .provider_document(a, "sync:starred")
        .await
        .unwrap()
        .unwrap();
    let mut state: serde_json::Value = serde_json::from_str(&raw).unwrap();
    state["gmail"][field] = value;
    app.store
        .put_provider_document(a, "sync:starred", &state.to_string())
        .await
        .unwrap();
}

#[tokio::test]
async fn gmail_starred_localized_uid_delta_preserves_multi_label_archived_unstar_and_open() {
    let (_dir, mut app, user, a, _) = setup(0, 0).await;
    let provider = install(&app, &a, true, 73).await;
    gmail_catalogue(&app, &a, false).await;
    provider.primary.store(true, Ordering::SeqCst);
    tick(&app, &a).await.unwrap();
    tick(&app, &a).await.unwrap();
    assert_eq!(rows(&app, &a).await.len(), 73);
    assert_eq!(
        provider.primary_reads.lock().await.as_slice(),
        &[
            ("[Gmail]/Tärniga".into(), 50),
            ("[Gmail]/Tärniga".into(), 23)
        ]
    );
    assert!(provider.visits.lock().await.is_empty());

    app.mail = MailRuntime::default();
    app.mail
        .providers
        .lock()
        .await
        .insert(a.id().into(), provider.clone());
    set_gmail_timer(&app, &a, "due", 0.into()).await;
    tick(&app, &a).await.unwrap();
    assert_eq!(provider.primary_reads.lock().await.last().unwrap().1, 0);

    let original = rows(&app, &a)
        .await
        .into_iter()
        .find(|m| m.provider_id == "gmail:10")
        .unwrap();
    assert!(original.folder_ids.contains(&"Project A".into()));
    assert!(original.folder_ids.contains(&"Project B".into()));
    provider.explicitly_removed.store(10, Ordering::SeqCst);
    provider.count.store(74, Ordering::SeqCst);
    set_gmail_timer(&app, &a, "due", 0.into()).await;
    tick(&app, &a).await.unwrap();
    assert_eq!(provider.primary_reads.lock().await.last().unwrap().1, 1);
    assert!(rows(&app, &a)
        .await
        .iter()
        .any(|m| m.provider_id == "gmail:74"));

    // A successful positive inventory and a no-result confirmation do not clear a flag.
    set_gmail_timer(&app, &a, "verify_after", "".into()).await;
    set_gmail_timer(&app, &a, "verify_due", 0.into()).await;
    for _ in 0..40 {
        tick(&app, &a).await.unwrap();
    }
    assert!(provider.verification_count.load(Ordering::SeqCst) > 0);
    assert!(app.store.message(&a, &original.id).await.unwrap().starred);

    provider.verify_available.store(true, Ordering::SeqCst);
    set_gmail_timer(&app, &a, "verify_after", "".into()).await;
    set_gmail_timer(&app, &a, "verify_due", 0.into()).await;
    for _ in 0..40 {
        tick(&app, &a).await.unwrap();
    }
    let unstarred = app.store.message(&a, &original.id).await.unwrap();
    assert!(!unstarred.starred);
    assert_eq!(
        unstarred.folder_ids,
        vec!["Project A", "Project B", "[Gmail]/Kõik kirjad"]
    );
    assert!(!rows(&app, &a).await.iter().any(|m| m.id == original.id));
    let public = search(
        &app,
        &user,
        serde_json::json!({"q":"is:starred","account":a.id()}),
    )
    .await
    .unwrap();
    assert!(!public.rows.iter().any(|m| m.id == original.id));
    let opened = app
        .mail
        .content(&app.store, &a, &original.id)
        .await
        .unwrap();
    assert_eq!(opened.text.trim(), "Synthetic only");
    assert!(!opened.message.starred);
    assert!(provider.visits.lock().await.is_empty());
}

#[tokio::test]
async fn gmail_starred_epoch_change_and_unavailable_or_ambiguous_role() {
    let (_dir, app, _, a, _) = setup(0, 0).await;
    let provider = install(&app, &a, true, 1).await;
    gmail_catalogue(&app, &a, false).await;
    provider.primary.store(true, Ordering::SeqCst);
    tick(&app, &a).await.unwrap();
    provider.epoch.store(2, Ordering::SeqCst);
    set_gmail_timer(&app, &a, "due", 0.into()).await;
    tick(&app, &a).await.unwrap();
    assert_eq!(provider.primary_reads.lock().await.last().unwrap().1, 1);
    assert!(rows(&app, &a).await[0].starred);

    provider.primary_available.store(false, Ordering::SeqCst);
    set_gmail_timer(&app, &a, "due", 0.into()).await;
    tick(&app, &a).await.unwrap();
    assert!(provider.visits.lock().await.is_empty());
    tick(&app, &a).await.unwrap();
    assert_eq!(provider.visits.lock().await.len(), 1);
    assert!(rows(&app, &a).await[0].starred);

    gmail_catalogue(&app, &a, true).await;
    provider.primary_available.store(true, Ordering::SeqCst);
    tick(&app, &a).await.unwrap();
    assert_eq!(provider.primary_reads.lock().await.len(), 2);
    assert_eq!(provider.visits.lock().await.len(), 2);
}

#[tokio::test]
async fn ordinary_imap_never_assumes_gmail_flagged_coverage() {
    let (_dir, app, _, a, _) = setup(0, 0).await;
    let provider = install(&app, &a, false, 1).await;
    gmail_catalogue(&app, &a, false).await;
    provider.primary.store(true, Ordering::SeqCst);
    tick(&app, &a).await.unwrap();
    assert!(provider.primary_reads.lock().await.is_empty());
    assert_eq!(provider.visits.lock().await.len(), 1);
}
