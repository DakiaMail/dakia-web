//! Loopback-only integration fixture. The production router and authorization
//! are unchanged; only the mail provider and test control route are synthetic.
use super::*;
use axum::{extract::State, http::StatusCode, middleware::Next, response::Response, Json};
use std::collections::BTreeSet;
use tokio::sync::Notify;

#[derive(Default)]
struct ReloadControl {
    hold_inbox: AtomicBool,
    hold_verification: AtomicBool,
    inbox_waits: AtomicUsize,
    new_mail: AtomicBool,
    writes: AtomicUsize,
    readbacks: AtomicUsize,
    archived: Mutex<BTreeSet<u32>>,
    release: Notify,
}
struct ReloadProvider {
    account: String,
    control: Arc<ReloadControl>,
}
#[async_trait]
impl p::MailProvider for ReloadProvider {
    fn account_id(&self) -> &str {
        &self.account
    }
    fn supports_head(&self) -> bool {
        true
    }
    async fn head(
        &self,
        folder: &str,
        after: Option<&p::HeadCheckpoint>,
    ) -> p::Result<p::HeadPage> {
        let mut page = self.scan(folder, &p::Search::default(), None, 50).await?;
        page.rows
            .retain(|row| after.is_none_or(|checkpoint| row.reference.uid > checkpoint.uid));
        Ok(p::HeadPage {
            rows: page.rows,
            checkpoint: p::HeadCheckpoint {
                account_id: self.account.clone(),
                folder: folder.into(),
                uidvalidity: 1,
                uid: if self.control.new_mail.load(Ordering::SeqCst) {
                    3
                } else {
                    2
                },
            },
        })
    }
    async fn probe(&self) -> p::Result<p::Probe> {
        Ok(p::Probe {
            capabilities: vec!["X-GM-EXT-1".into()],
            folders: self.folders().await?,
            full_search_coverage: true,
        })
    }
    async fn folders(&self) -> p::Result<Vec<p::Folder>> {
        Ok([("INBOX", "Inbox"), ("[Gmail]/All Mail", "All")]
            .into_iter()
            .map(|(name, role)| p::Folder {
                name: name.into(),
                selectable: true,
                attributes: vec![role.into()],
            })
            .collect())
    }
    async fn scan(
        &self,
        folder: &str,
        _: &p::Search,
        _: Option<&p::PageToken>,
        _: usize,
    ) -> p::Result<p::Page> {
        let archived = self.control.archived.lock().await;
        let last = if self.control.new_mail.load(Ordering::SeqCst) {
            3
        } else {
            2
        };
        let rows = (1..=last).filter(|uid| folder != "INBOX" || !archived.contains(uid)).map(|uid| {
            let reference = p::MessageRef { graph_id: None, account_id: self.account.clone(), folder: folder.into(), uidvalidity: 1, uid };
            p::Metadata {
                identity: p::Identity::Gmail { account_id: self.account.clone(), message_id: u64::from(uid) }, reference,
                gmail_thread_id: None, labels: if archived.contains(&uid) { vec![] } else { vec!["\\Inbox".into()] },
                seen: true, starred: false, size: 200, internal_date: "02-Dec-2026 12:00:00 +0000".into(),
                headers: format!("From: sender@example.invalid\r\nTo: owner@example.invalid\r\nSubject: Saved inbox {uid}\r\nMessage-ID: <saved-inbox-{uid}@example.invalid>\r\n\r\n").into_bytes(),
            }
        }).collect();
        Ok(p::Page {
            rows,
            next: None,
            uidvalidity: 1,
            full_coverage: true,
        })
    }
    async fn search(
        &self,
        folder: &str,
        query: &p::Search,
        token: Option<&p::PageToken>,
        limit: usize,
    ) -> p::Result<p::Page> {
        self.scan(folder, query, token, limit).await
    }
    async fn fetch(&self, _: &p::MessageRef, _: u32) -> p::Result<Vec<u8>> {
        Ok(b"From: sender@example.invalid\r\nContent-Type: text/plain\r\n\r\nSynthetic saved mail only.".to_vec())
    }
    async fn wait_for_change(&self, _: &str, _: Duration) -> p::Result<bool> {
        Ok(false)
    }
    async fn mutate(
        &self,
        reference: &p::MessageRef,
        change: p::Mutation,
    ) -> p::Result<p::MutationResult> {
        assert_eq!(reference.account_id, self.account);
        assert!(matches!(change, p::Mutation::Archive));
        self.control.writes.fetch_add(1, Ordering::SeqCst);
        self.control.archived.lock().await.insert(reference.uid);
        // Tagged write completed; its subsequent read-back is unavailable.
        Err(p::error(
            p::ErrorKind::Uncertain,
            "synthetic acknowledged write; read-back stalled",
        ))
    }
    async fn verify_mutation(
        &self,
        reference: &p::MessageRef,
        identity: &p::Identity,
        change: &p::Mutation,
    ) -> p::Result<Option<p::MutationResult>> {
        assert_eq!(reference.account_id, self.account);
        assert!(
            matches!(identity, p::Identity::Gmail { account_id, message_id } if account_id == &self.account && *message_id == u64::from(reference.uid))
        );
        assert!(matches!(change, p::Mutation::Archive));
        self.control.readbacks.fetch_add(1, Ordering::SeqCst);
        loop {
            let released = self.control.release.notified();
            if !self.control.hold_verification.load(Ordering::SeqCst) {
                break;
            }
            released.await;
        }
        let in_all_mail = self
            .scan("[Gmail]/All Mail", &p::Search::default(), None, 50)
            .await?;
        let in_inbox = self.scan("INBOX", &p::Search::default(), None, 50).await?;
        let exact = |row: &p::Metadata| row.identity == *identity;
        if !in_all_mail.rows.iter().any(exact) || in_inbox.rows.iter().any(exact) {
            return Ok(None);
        }
        Ok(Some(p::MutationResult {
            destination: Some("[Gmail]/All Mail".into()),
            destination_reference: Some(p::MessageRef {
                folder: "[Gmail]/All Mail".into(),
                ..reference.clone()
            }),
            requires_rescan: true,
        }))
    }
    async fn submit(
        &self,
        _: &p::mime::PreparedMessage,
        _: &dyn p::SubmissionGate,
    ) -> p::SubmissionOutcome {
        panic!("no SMTP in synthetic fixture")
    }
    async fn reconcile_sent(&self, _: &str, _: &[u8]) -> p::Result<p::SentOutcome> {
        panic!("no Sent writes in synthetic fixture")
    }
}

async fn gate_inbox(
    State(control): State<Arc<ReloadControl>>,
    request: axum::extract::Request,
    next: Next,
) -> Response {
    if request.uri().path() == "/api/search" && control.hold_inbox.load(Ordering::SeqCst) {
        control.inbox_waits.fetch_add(1, Ordering::SeqCst);
        loop {
            let released = control.release.notified();
            if !control.hold_inbox.load(Ordering::SeqCst) {
                break;
            }
            released.await;
        }
    }
    next.run(request).await
}
async fn control_get(State(control): State<Arc<ReloadControl>>) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "writes": control.writes.load(Ordering::SeqCst), "readbacks": control.readbacks.load(Ordering::SeqCst),
        "inbox_waits": control.inbox_waits.load(Ordering::SeqCst),
    }))
}
async fn control_set(
    State(control): State<Arc<ReloadControl>>,
    Json(body): Json<serde_json::Value>,
) -> StatusCode {
    if let Some(hold) = body["hold_inbox"].as_bool() {
        control.hold_inbox.store(hold, Ordering::SeqCst);
    }
    if let Some(hold) = body["hold_verification"].as_bool() {
        control.hold_verification.store(hold, Ordering::SeqCst);
    }
    if let Some(new_mail) = body["new_mail"].as_bool() {
        control.new_mail.store(new_mail, Ordering::SeqCst);
    }
    control.release.notify_waiters();
    StatusCode::NO_CONTENT
}

#[tokio::test]
#[ignore = "loopback fixture started by playwright.inbox-reload.config.ts only"]
async fn browser_inbox_reload_fixture() {
    use base64::Engine;
    use sha2::{Digest, Sha256};
    let (_dir, mut app, user, a, _) = setup(0, 0).await;
    let control = Arc::new(ReloadControl::default());
    control.hold_verification.store(true, Ordering::SeqCst);
    let provider = Arc::new(ReloadProvider {
        account: a.id().into(),
        control: control.clone(),
    });
    app.mail
        .providers
        .lock()
        .await
        .insert(a.id().into(), provider);
    app.mail.probe(&app.store, &a).await.unwrap();
    app.mail
        .snapshot_page(&app.store, &a, "INBOX", None)
        .await
        .unwrap();
    let origin = "http://127.0.0.1:4338";
    app.config = Arc::new(crate::Config {
        origin: origin.into(),
        issuer: "https://id.example.invalid".into(),
        client_id: "synthetic".into(),
        client_secret: "synthetic-only".into(),
        web_root: std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../apps/web/dist")
            .to_string_lossy()
            .into(),
    });
    sqlx::query("INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES(?,?,?,?)")
        .bind(
            base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(Sha256::digest(b"inbox-reload-fixture")),
        )
        .bind(&user)
        .bind("synthetic-csrf")
        .bind(4102444800_i64)
        .execute(app.store.sqlite_control_for_test())
        .await
        .unwrap();
    let worker_app = app.clone();
    let worker = tokio::spawn(async move {
        loop {
            crate::mutations::tick(&worker_app, &a).await.unwrap();
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    });
    let router = crate::router(app)
        .route(
            "/__synthetic/inbox-reload",
            axum::routing::get(control_get)
                .put(control_set)
                .with_state(control.clone()),
        )
        .layer(axum::middleware::from_fn_with_state(control, gate_inbox));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:4338")
        .await
        .unwrap();
    println!("Synthetic inbox reload fixture ready at {origin}");
    axum::serve(listener, router).await.unwrap();
    worker.abort();
}
