use super::*;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Mutex,
};
struct Provider {
    outcome: p::SubmissionOutcome,
    sends: AtomicUsize,
    filings: AtomicUsize,
    raw: Mutex<Vec<u8>>,
    revoke_before_data: Option<(Store, String, String)>,
}
fn unsupported<T>() -> p::Result<T> {
    Err(p::ProviderError {
        kind: p::ErrorKind::Unsupported,
        message: "fixture".into(),
    })
}
#[async_trait]
impl MailProvider for Provider {
    fn account_id(&self) -> &str {
        "fixture"
    }
    async fn probe(&self) -> p::Result<p::Probe> {
        unsupported()
    }
    async fn scan(
        &self,
        _: &str,
        _: &p::Search,
        _: Option<&p::PageToken>,
        _: usize,
    ) -> p::Result<p::Page> {
        unsupported()
    }
    async fn search(
        &self,
        _: &str,
        _: &p::Search,
        _: Option<&p::PageToken>,
        _: usize,
    ) -> p::Result<p::Page> {
        unsupported()
    }
    async fn wait_for_change(&self, _: &str, _: Duration) -> p::Result<bool> {
        unsupported()
    }
    async fn fetch(&self, _: &p::MessageRef, _: u32) -> p::Result<Vec<u8>> {
        unsupported()
    }
    async fn mutate(&self, _: &p::MessageRef, _: p::Mutation) -> p::Result<p::MutationResult> {
        unsupported()
    }
    async fn submit(
        &self,
        prepared: &PreparedMessage,
        gate: &dyn SubmissionGate,
    ) -> p::SubmissionOutcome {
        if let Some((store, user, connection)) = &self.revoke_before_data {
            store
                .control_repository()
                .edit_agent(user, connection, "Agent", false, false)
                .await
                .unwrap();
        }
        if let Err(error) = gate.begin_data().await {
            return p::SubmissionOutcome::Failed { kind: error.kind };
        }
        self.sends.fetch_add(1, Ordering::SeqCst);
        *self.raw.lock().unwrap() = prepared.raw().to_vec();
        self.outcome.clone()
    }
    async fn reconcile_sent(&self, _: &str, raw: &[u8]) -> p::Result<p::SentOutcome> {
        assert_eq!(raw, self.raw.lock().unwrap().as_slice());
        Ok(if self.filings.fetch_add(1, Ordering::SeqCst) == 0 {
            p::SentOutcome::FilingUnknown
        } else {
            p::SentOutcome::AlreadyPresent("Sent Items".into())
        })
    }
}
async fn setup(alias: Option<&str>) -> (tempfile::TempDir, Store, AuthorizedAccount, Submission) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path(), [1; 32]).await.unwrap();
    let user = store
        .user("https://fixture.invalid", "owner")
        .await
        .unwrap();
    let input: ConnectAccount = serde_json::from_value(serde_json::json!({"email":"owner@example.invalid","display_name":"Fixture","provider":"imap","imap_host":"imap.example.invalid","imap_port":993,"imap_tls":"implicit","smtp_host":"smtp.example.invalid","smtp_port":465,"smtp_tls":"implicit","username":"owner","password":"fixture-only"})).unwrap();
    let account = store.connect(&user, &input).await.unwrap();
    let a = store.authorize(&user, &account.id).await.unwrap();
    let mut draft: Draft = serde_json::from_value(serde_json::json!({"id":"draft","account_id":a.id(),"revision":0,"to":[{"email":"recipient@example.invalid","name":null}],"cc":[],"bcc":[{"email":"private@example.invalid","name":null}],"subject":"Synthetic only","text":"Original snapshot","html":"<p>Original snapshot</p>","in_reply_to":null,"references":[],"attachments":[],"saved_at":""})).unwrap();
    draft.from_alias = alias.map(str::to_owned);
    let draft = store.save_draft(&a, draft).await.unwrap();
    let submission = store
        .submit(
            &a,
            &SubmitRequest {
                operation_id: "once".into(),
                draft_id: draft.id,
                expected_revision: draft.revision,
                due_at: None,
                timezone: "UTC".into(),
            },
        )
        .await
        .unwrap();
    let same = store
        .submit(
            &a,
            &SubmitRequest {
                operation_id: "once".into(),
                draft_id: submission.draft_id.clone(),
                expected_revision: submission.draft_revision,
                due_at: None,
                timezone: "UTC".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(same.id, submission.id);
    let claimed = store
        .due_submission(&a, "9999-01-01T00:00:00.000Z")
        .await
        .unwrap()
        .unwrap();
    (dir, store, a, claimed)
}
#[tokio::test]
async fn send_as_uses_the_snapshot_and_rechecks_the_alias_on_retry() {
    let alias = "sales@example.invalid";
    let (_dir, store, account, submission) = setup(Some(alias)).await;
    assert!(matches!(
        prepare(&store, &account, &submission).await,
        Err(dakia_storage::Error::Invalid)
    ));
    let settings = MailboxSettings {
        send_as: vec![alias.into()],
        ..Default::default()
    };
    store
        .put_provider_document(
            &account,
            "mailbox-settings",
            &serde_json::to_string(&settings).unwrap(),
        )
        .await
        .unwrap();
    let mut draft = store.draft(&account, "draft").await.unwrap();
    draft.from_alias = None;
    store.save_draft(&account, draft).await.unwrap();

    let prepared = prepare(&store, &account, &submission).await.unwrap();
    let restored = prepare(&store, &account, &submission).await.unwrap();
    assert_eq!(prepared.raw(), restored.raw());
    let message = mail_parser::MessageParser::default()
        .parse(restored.raw())
        .unwrap();
    assert_eq!(
        message.from().unwrap().first().unwrap().address(),
        Some(alias)
    );
    let without_aliases = MailboxSettings::default();
    store
        .put_provider_document(
            &account,
            "mailbox-settings",
            &serde_json::to_string(&without_aliases).unwrap(),
        )
        .await
        .unwrap();
    assert!(matches!(
        prepare(&store, &account, &submission).await,
        Err(dakia_storage::Error::Invalid)
    ));
}

#[tokio::test]
async fn smtp_outcomes_are_durable_and_filing_never_resends() {
    for (outcome, expected) in [
        (
            p::SubmissionOutcome::Accepted {
                response: "ok".into(),
            },
            SubmissionState::Accepted,
        ),
        (
            p::SubmissionOutcome::DeliveryUnknown,
            SubmissionState::DeliveryUnknown,
        ),
        (
            p::SubmissionOutcome::Failed {
                kind: p::ErrorKind::Retryable,
            },
            SubmissionState::Failed,
        ),
    ] {
        let (_dir, store, a, s) = setup(None).await;
        let provider = Provider {
            outcome,
            sends: AtomicUsize::new(0),
            filings: AtomicUsize::new(0),
            raw: Mutex::new(Vec::new()),
            revoke_before_data: None,
        };
        let mut draft = store.draft(&a, "draft").await.unwrap();
        draft.text = "Newer draft must not be sent".into();
        store.save_draft(&a, draft).await.unwrap();
        deliver(&store, &a, &provider, &s).await.unwrap();
        assert_eq!(store.submission(&a, &s.id).await.unwrap().state, expected);
        assert!(store
            .due_submission(&a, "9999-01-01T00:00:00.000Z")
            .await
            .unwrap()
            .is_none());
        let bytes = provider.raw.lock().unwrap().clone();
        let mime = mail_parser::MessageParser::default().parse(&bytes).unwrap();
        assert!(mime.bcc().is_none());
        assert!(mime.body_text(0).unwrap().contains("Original snapshot"));
        assert_eq!(
            store
                .mime(&a, &s.id)
                .await
                .unwrap()
                .unwrap()
                .recipients
                .len(),
            2
        );
        file(&store, &a, &provider).await.unwrap();
        assert!(store
            .provider_document(&a, "sync:head-at:Sent Items")
            .await
            .unwrap()
            .is_none());
        file(&store, &a, &provider).await.unwrap();
        assert_eq!(provider.sends.load(Ordering::SeqCst), 1);
        if expected == SubmissionState::Accepted {
            assert_eq!(
                store.submission(&a, &s.id).await.unwrap().filing_status,
                FilingStatus::Filed
            );
            assert_eq!(provider.filings.load(Ordering::SeqCst), 2);
            assert_eq!(
                store
                    .provider_document(&a, "sync:head-at:Sent Items")
                    .await
                    .unwrap()
                    .as_deref(),
                Some("0")
            );
        } else {
            assert_eq!(provider.filings.load(Ordering::SeqCst), 0);
        }
    }
}

struct ProviderManagedFiling {
    account: String,
}
#[async_trait]
impl MailProvider for ProviderManagedFiling {
    fn account_id(&self) -> &str {
        &self.account
    }
    async fn probe(&self) -> p::Result<p::Probe> {
        unreachable!()
    }
    async fn scan(&self, _: &str, _: &p::Search, _: Option<&p::PageToken>, _: usize) -> p::Result<p::Page> {
        unreachable!()
    }
    async fn search(&self, _: &str, _: &p::Search, _: Option<&p::PageToken>, _: usize) -> p::Result<p::Page> {
        unreachable!()
    }
    async fn fetch(&self, _: &p::MessageRef, _: u32) -> p::Result<Vec<u8>> {
        unreachable!()
    }
    async fn mutate(&self, _: &p::MessageRef, _: p::Mutation) -> p::Result<p::MutationResult> {
        unreachable!()
    }
    async fn wait_for_change(&self, _: &str, _: Duration) -> p::Result<bool> {
        unreachable!()
    }
    async fn submit(
        &self,
        _: &PreparedMessage,
        gate: &dyn SubmissionGate,
    ) -> p::SubmissionOutcome {
        gate.begin_data().await.unwrap();
        p::SubmissionOutcome::Accepted { response: "ok".into() }
    }
    async fn reconcile_sent(&self, _: &str, _: &[u8]) -> p::Result<p::SentOutcome> {
        Ok(p::SentOutcome::ProviderManaged)
    }
}

#[tokio::test]
async fn provider_managed_filing_wakes_discovered_sent_head() {
    let (_dir, store, a, claimed) = setup(None).await;
    store
        .put_provider_document(
            &a,
            "probe",
            &serde_json::to_string(&p::Probe {
                capabilities: vec![],
                folders: vec![p::Folder {
                    name: "[Gmail]/Sent Mail".into(),
                    selectable: true,
                    attributes: vec!["\\Sent".into()],
                }],
                full_search_coverage: true,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let provider = ProviderManagedFiling {
        account: a.id().into(),
    };
    deliver(&store, &a, &provider, &claimed).await.unwrap();
    file(&store, &a, &provider).await.unwrap();
    assert_eq!(
        store.submission(&a, &claimed.id).await.unwrap().filing_status,
        FilingStatus::NotRequired
    );
    assert_eq!(
        store
            .provider_document(&a, "sync:head-at:[Gmail]/Sent Mail")
            .await
            .unwrap()
            .as_deref(),
        Some("0")
    );
}
#[tokio::test]
async fn agent_send_permission_is_checked_again_at_smtp_boundary() {
    let (_dir, store, a, old) = setup(None).await;
    let c = store
        .control_repository()
        .create_agent(a.user_id(), "connection-fixture", "Agent", "hash-only", 0)
        .await
        .unwrap();
    store
        .control_repository()
        .edit_agent(a.user_id(), &c.id, "Agent", true, false)
        .await
        .unwrap();
    let original_state = store.accounts(a.user_id()).await.unwrap()[0].state.clone();
    let s = store
        .submit(
            &a,
            &SubmitRequest {
                operation_id: format!("agent/{}/request", c.id),
                draft_id: old.draft_id,
                expected_revision: old.draft_revision,
                due_at: None,
                timezone: "UTC".into(),
            },
        )
        .await
        .unwrap();
    let s = store
        .transition(
            &a,
            &s.id,
            SubmissionState::Scheduled,
            SubmissionState::Claimed,
        )
        .await
        .unwrap();
    let provider = Provider {
        outcome: p::SubmissionOutcome::Accepted {
            response: "ok".into(),
        },
        sends: AtomicUsize::new(0),
        filings: AtomicUsize::new(0),
        raw: Mutex::new(Vec::new()),
        revoke_before_data: Some((store.clone(), a.user_id().into(), c.id)),
    };
    deliver(&store, &a, &provider, &s).await.unwrap();
    assert_eq!(
        store.accounts(a.user_id()).await.unwrap()[0].state,
        original_state
    );
    assert!(!agent_send_allowed(&store, &a, &s).await.unwrap());
    assert_eq!(provider.sends.load(Ordering::SeqCst), 0);
    assert_eq!(
        store.submission(&a, &s.id).await.unwrap().state,
        SubmissionState::Failed
    );
}

#[tokio::test]
async fn cancel_before_data_prevents_send() {
    let (_dir, store, a, s) = setup(None).await;
    store
        .transition(
            &a,
            &s.id,
            SubmissionState::Claimed,
            SubmissionState::Cancelled,
        )
        .await
        .unwrap();
    let provider = Provider {
        outcome: p::SubmissionOutcome::Accepted {
            response: "ok".into(),
        },
        sends: AtomicUsize::new(0),
        filings: AtomicUsize::new(0),
        raw: Mutex::new(Vec::new()),
        revoke_before_data: None,
    };
    deliver(&store, &a, &provider, &s).await.unwrap();
    assert_eq!(provider.sends.load(Ordering::SeqCst), 0);
    assert_eq!(
        store.submission(&a, &s.id).await.unwrap().state,
        SubmissionState::Cancelled
    );
}
