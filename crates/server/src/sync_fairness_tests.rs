//! Synthetic multi-page Gmail/IMAP through the real scheduler and refresh lane.
use super::*;
#[path = "head_sync_tests.rs"]
mod head_sync_tests;
#[path = "idle_pipeline_tests.rs"]
mod idle_pipeline_tests;
#[path = "refresh_capacity_tests.rs"]
mod refresh_capacity_tests;
#[path = "scheduler_tests.rs"]
mod scheduler_tests;

struct PagedProvider {
    base: Arc<InboxProvider>,
    limited: bool,
    visited: Mutex<Vec<(String, u32)>>,
    active: AtomicUsize,
    maximum: AtomicUsize,
    heads: AtomicBool,
    head_calls: AtomicUsize,
    arrival_uid: AtomicUsize,
    idle_hints: AtomicBool,
    delay_ms: AtomicUsize,
    head_delay_ms: AtomicUsize,
    cold_rows: AtomicUsize,
    mutations: AtomicUsize,
}
#[async_trait]
impl p::MailProvider for PagedProvider {
    fn supports_head(&self) -> bool {
        self.heads.load(Ordering::SeqCst)
    }
    async fn head(
        &self,
        folder: &str,
        after: Option<&p::HeadCheckpoint>,
    ) -> p::Result<p::HeadPage> {
        let active = self.active.fetch_add(1, Ordering::SeqCst) + 1;
        self.maximum.fetch_max(active, Ordering::SeqCst);
        self.head_calls.fetch_add(1, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(
            self.head_delay_ms.load(Ordering::SeqCst) as u64,
        ))
        .await;
        self.active.fetch_sub(1, Ordering::SeqCst);
        if self.base.fail.load(Ordering::SeqCst) {
            return Err(p::error(p::ErrorKind::Retryable, "head fixture failure"));
        }
        let uid = 101 + self.arrival_uid.load(Ordering::SeqCst) as u32;
        let reference = p::MessageRef {
            graph_id: None,
            account_id: self.base.account.clone(),
            folder: folder.into(),
            uidvalidity: 1,
            uid,
        };
        let rows = if after.is_none_or(|c| c.uid < uid) {
            vec![p::Metadata {
            identity: p::Identity::Imap(reference.clone()), reference, gmail_thread_id: None, labels: vec![],
            seen: true, starred: false, size: 100, internal_date: if uid == 101 { "29-Oct-2026 00:00:00 +0000".into() } else { (chrono::Utc::now() + chrono::Duration::hours(1)).format("%d-%b-%Y %H:%M:%S %z").to_string() },
            headers: format!("From: fixture@example.invalid\r\nSubject: New head\r\nMessage-ID: <head-{uid}@example.invalid>\r\n\r\n").into_bytes(),
        }]
        } else {
            vec![]
        };
        Ok(p::HeadPage {
            rows,
            checkpoint: p::HeadCheckpoint {
                account_id: self.base.account.clone(),
                folder: folder.into(),
                uidvalidity: 1,
                uid,
            },
        })
    }
    fn account_id(&self) -> &str {
        &self.base.account
    }
    async fn probe(&self) -> p::Result<p::Probe> {
        Ok(p::Probe {
            capabilities: vec![],
            folders: self.folders().await?,
            full_search_coverage: !self.limited,
        })
    }
    async fn folders(&self) -> p::Result<Vec<p::Folder>> {
        Ok(["INBOX", "Archive", "Sent"]
            .into_iter()
            .map(|name| p::Folder {
                name: name.into(),
                selectable: true,
                attributes: vec![],
            })
            .collect())
    }
    async fn scan(
        &self,
        folder: &str,
        query: &p::Search,
        token: Option<&p::PageToken>,
        _: usize,
    ) -> p::Result<p::Page> {
        if query.starred == Some(true) {
            return Ok(p::Page {
                rows: vec![],
                next: None,
                uidvalidity: 1,
                full_coverage: false,
            });
        }
        let active = self.active.fetch_add(1, Ordering::SeqCst) + 1;
        self.maximum.fetch_max(active, Ordering::SeqCst);
        let cold_rows = self.cold_rows.load(Ordering::SeqCst);
        let page = token.map_or(0, |t| {
            if cold_rows == 0 {
                t.before_uid
            } else {
                (3 * cold_rows as u32 - t.before_uid) / cold_rows as u32 + 1
            }
        });
        self.visited.lock().await.push((folder.into(), page));
        tokio::time::sleep(Duration::from_millis(
            self.delay_ms.load(Ordering::SeqCst) as u64
        ))
        .await;
        self.active.fetch_sub(1, Ordering::SeqCst);
        if folder == "INBOX" && self.base.fail.load(Ordering::SeqCst) {
            return Err(p::error(p::ErrorKind::Retryable, "synthetic failure"));
        }
        let rows = (0..cold_rows).map(|i| {
            let uid = (3 - page) * cold_rows as u32 - i as u32;
            let reference = p::MessageRef { graph_id: None, account_id: self.base.account.clone(), folder: folder.into(), uidvalidity: 1, uid };
            p::Metadata {
                identity: p::Identity::Imap(reference.clone()), reference,
                gmail_thread_id: None, labels: vec![], seen: true, starred: false, size: 5000,
                internal_date: "29-Oct-2026 00:00:00 +0000".into(),
                headers: format!("From: fixture@example.invalid\r\nSubject: Cold {folder} {uid}\r\nMessage-ID: <{folder}-{uid}@example.invalid>\r\nX-Padding: {}\r\n\r\n", "x".repeat(2048)).into_bytes(),
            }
        }).collect();
        Ok(p::Page {
            rows,
            uidvalidity: 1,
            full_coverage: !self.limited,
            next: (page < 2).then(|| p::PageToken {
                graph_next: None,
                account_id: self.base.account.clone(),
                folder: folder.into(),
                uidvalidity: 1,
                upper_uid: if cold_rows == 0 {
                    100
                } else {
                    3 * cold_rows as u32
                },
                before_uid: if cold_rows == 0 {
                    page + 1
                } else {
                    (2 - page) * cold_rows as u32 + 1
                },
                query: p::Search::default(),
                modseq: None,
            }),
        })
    }
    async fn search(
        &self,
        f: &str,
        q: &p::Search,
        t: Option<&p::PageToken>,
        n: usize,
    ) -> p::Result<p::Page> {
        if q.starred == Some(true) {
            return Ok(p::Page {
                rows: vec![],
                next: None,
                uidvalidity: 1,
                full_coverage: false,
            });
        }
        self.scan(f, q, t, n).await
    }
    async fn fetch(&self, _: &p::MessageRef, _: u32) -> p::Result<Vec<u8>> {
        // Executor body-index pages may follow metadata. This fixture has no
        // content; fail normally so metadata fairness is still exercised.
        Err(p::error(
            p::ErrorKind::Unsupported,
            "fixture body unavailable",
        ))
    }
    async fn mutate(
        &self,
        _: &p::MessageRef,
        mutation: p::Mutation,
    ) -> p::Result<p::MutationResult> {
        assert!(
            matches!(mutation, p::Mutation::Seen(_) | p::Mutation::Archive),
            "only disposable read/archive tests"
        );
        self.mutations.fetch_add(1, Ordering::SeqCst);
        Ok(p::MutationResult {
            destination: None,
            destination_reference: None,
            requires_rescan: false,
        })
    }
    async fn wait_for_change(&self, _: &str, _: Duration) -> p::Result<bool> {
        Ok(self.idle_hints.load(Ordering::SeqCst))
    }
    async fn submit(
        &self,
        _: &p::mime::PreparedMessage,
        _: &dyn p::SubmissionGate,
    ) -> p::SubmissionOutcome {
        panic!("no send")
    }
    async fn reconcile_sent(&self, _: &str, _: &[u8]) -> p::Result<p::SentOutcome> {
        panic!("no filing")
    }
}
async fn paged(
    limited: bool,
) -> (
    tempfile::TempDir,
    crate::App,
    String,
    dakia_storage::AuthorizedAccount,
    Arc<PagedProvider>,
) {
    let (dir, app, user, original, base) = setup(0, 0).await;
    let mut input = app.store.credential(&original).await.unwrap();
    input.provider = if limited {
        ProviderKind::Gmail
    } else {
        ProviderKind::Imap
    };
    let account = app.store.connect(&user, &input).await.unwrap();
    let a = app.store.authorize(&user, &account.id).await.unwrap();
    let provider = Arc::new(PagedProvider {
        base: Arc::new(InboxProvider {
            account: a.id().into(),
            count: 0,
            delay: 0,
            scans: AtomicUsize::new(0),
            fail: AtomicBool::new(false),
        }),
        limited,
        visited: Mutex::default(),
        active: AtomicUsize::new(0),
        maximum: AtomicUsize::new(0),
        heads: AtomicBool::new(false),
        head_calls: AtomicUsize::new(0),
        arrival_uid: AtomicUsize::new(0),
        idle_hints: AtomicBool::new(false),
        delay_ms: AtomicUsize::new(10),
        head_delay_ms: AtomicUsize::new(10),
        cold_rows: AtomicUsize::new(0),
        mutations: AtomicUsize::new(0),
    });
    assert_eq!(base.scans.load(Ordering::SeqCst), 0);
    app.mail
        .providers
        .lock()
        .await
        .insert(a.id().into(), provider.clone());
    app.mail.probe(&app.store, &a).await.unwrap();
    (dir, app, user, a, provider)
}
#[tokio::test]
async fn recent_heads_cover_both_arrival_folders_without_archive_walks() {
    for gmail in [false, true] {
        let (_dir, app, user, a, p) = paged(gmail).await;
        p.heads.store(true, Ordering::SeqCst);
        assert!(crate::sync::tick(&app, &a).await.unwrap());
        for _ in 0..12 {
            assert!(!crate::sync::tick(&app, &a).await.unwrap());
        }
        assert_eq!(p.head_calls.load(Ordering::SeqCst), 2);
        for folder in ["INBOX", "Sent"] {
            let page=search(&app,&user,serde_json::json!({"q":format!("folder:{folder}"),"accounts":a.id(),"cache_first":true})).await.unwrap();
            assert_eq!(page.rows.len(), 1);
            assert!(!page.pending);
            assert_eq!(page.coverage[0].state, CoverageState::Partial);
        }
        assert!(p.visited.lock().await.is_empty());
    }
}

#[tokio::test]
async fn failed_head_preserves_saved_mail_and_retries_without_history() {
    let (_dir, app, _, a, p) = paged(true).await;
    p.heads.store(true, Ordering::SeqCst);
    crate::sync::tick(&app, &a).await.unwrap();
    let checkpoint = app
        .store
        .provider_document(&a, "sync:head:INBOX")
        .await
        .unwrap()
        .unwrap();
    app.store
        .put_provider_document(&a, "sync:head-at:INBOX", "0")
        .await
        .unwrap();
    p.base.fail.store(true, Ordering::SeqCst);
    assert!(app.mail.check_head(&app.store, &a, "INBOX").await.is_err());
    assert_eq!(
        app.store.inbox_coverage(&a).await.unwrap().state,
        CoverageState::Error
    );
    assert_eq!(
        app.store
            .provider_document(&a, "sync:head:INBOX")
            .await
            .unwrap()
            .unwrap(),
        checkpoint
    );
    assert_eq!(app.store.inbox_rows(&a, None, None).await.unwrap().len(), 1);
    p.base.fail.store(false, Ordering::SeqCst);
    p.arrival_uid.store(1, Ordering::SeqCst);
    assert!(!app.mail.check_head(&app.store, &a, "INBOX").await.unwrap());
    tokio::time::sleep(Duration::from_millis(5100)).await;
    assert!(app.mail.check_head(&app.store, &a, "INBOX").await.unwrap());
    assert!(app.store.inbox_coverage(&a).await.unwrap().error.is_none());
    assert_eq!(app.store.inbox_rows(&a, None, None).await.unwrap().len(), 2);
    assert!(p.visited.lock().await.is_empty());
}

#[tokio::test]
async fn concurrent_background_and_request_refreshes_share_the_head_cooldown() {
    let (_dir, app, user, a, p) = paged(true).await;
    p.heads.store(true, Ordering::SeqCst);
    tokio::join!(
        async {
            for _ in 0..12 {
                crate::sync::tick(&app, &a).await.unwrap();
            }
        },
        async {
            for _ in 0..12 {
                search(
                    &app,
                    &user,
                    serde_json::json!({"q":"folder:INBOX","accounts":a.id()}),
                )
                .await
                .unwrap();
            }
        }
    );
    wait_refresh(&app, &a).await;
    // A Sent commit can invalidate an in-flight INBOX observation once.
    let calls = p.head_calls.load(Ordering::SeqCst);
    assert!((2..=3).contains(&calls));
    assert!(!crate::sync::tick(&app, &a).await.unwrap());
    assert_eq!(p.head_calls.load(Ordering::SeqCst), calls);
    assert_eq!(app.store.inbox_rows(&a, None, None).await.unwrap().len(), 1);
    assert!(p.visited.lock().await.is_empty());
}

#[tokio::test]
async fn no_legacy_maintenance_restart_after_folder_cache_expiry() {
    let (_dir, app, _, a, p) = paged(false).await;
    p.heads.store(true, Ordering::SeqCst);
    let maintenance = serde_json::json!({"Archive":{"due":0,"cursor":"old"}});
    let state = serde_json::json!({"folders":[],"index":2,"refreshed":0,"maintenance":maintenance});
    app.store
        .put_provider_document(&a, "sync:folders", &state.to_string())
        .await
        .unwrap();
    crate::sync::tick(&app, &a).await.unwrap();
    let saved: serde_json::Value = serde_json::from_str(
        &app.store
            .provider_document(&a, "sync:folders")
            .await
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(saved["maintenance"], maintenance);
    assert_eq!(saved["index"], 2);
    assert!(p.visited.lock().await.is_empty());
}

#[tokio::test]
async fn unsupported_heads_never_fall_back_to_unfiltered_history() {
    let (_dir, app, _, a, p) = paged(false).await;
    assert!(!crate::sync::tick(&app, &a).await.unwrap());
    assert!(p.visited.lock().await.is_empty());
    assert!(app
        .store
        .provider_document(&a, "sync:head:INBOX")
        .await
        .unwrap()
        .is_none());
}
