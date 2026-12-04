use super::*;

struct BodyProvider {
    account: String,
    batches: Mutex<Vec<(String, Vec<u32>)>>,
    individual: Mutex<Vec<(String, u32)>>,
    missing: std::sync::atomic::AtomicBool,
}

fn mime(r: &p::MessageRef) -> Vec<u8> {
    format!(
        "From: fixture@example.invalid\r\nSubject: Test\r\n\r\n{} body {}",
        r.folder, r.uid
    )
    .into_bytes()
}

#[async_trait]
impl p::MailProvider for BodyProvider {
    fn account_id(&self) -> &str {
        &self.account
    }
    async fn probe(&self) -> p::Result<p::Probe> {
        unreachable!()
    }
    async fn scan(
        &self,
        folder: &str,
        _: &p::Search,
        _: Option<&p::PageToken>,
        _: usize,
    ) -> p::Result<p::Page> {
        let rows = [1, 2, 3, 4].into_iter().map(|uid| {
            let reference = p::MessageRef { graph_id: None, account_id: self.account.clone(), folder: folder.into(), uidvalidity: 1, uid };
            let age = match uid { 1 => 2, 2 => 89, 3 => 91, _ => 1 };
            p::Metadata {
                identity: p::Identity::Imap(reference.clone()), reference, gmail_thread_id: None,
                labels: vec![], seen: false, starred: false, size: if folder == "Sent" && uid == 4 { 70_000 } else { 100 },
                internal_date: (chrono::Utc::now() - chrono::Duration::days(age)).format("%d-%b-%Y %H:%M:%S %z").to_string(),
                headers: format!("From: fixture@example.invalid\r\nSubject: {folder} {uid}\r\nMessage-ID: <{folder}-{uid}@example.invalid>\r\n\r\n").into_bytes(),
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
        f: &str,
        q: &p::Search,
        t: Option<&p::PageToken>,
        n: usize,
    ) -> p::Result<p::Page> {
        self.scan(f, q, t, n).await
    }
    async fn fetch_batch(&self, refs: &[p::MessageRef], _: u32) -> p::Result<Vec<Vec<u8>>> {
        assert!(refs.iter().all(|r| r.account_id == self.account
            && r.folder == refs[0].folder
            && r.uidvalidity == refs[0].uidvalidity));
        self.batches
            .lock()
            .await
            .push((refs[0].folder.clone(), refs.iter().map(|r| r.uid).collect()));
        if refs[0].folder == "Archive" {
            return Err(p::error(
                p::ErrorKind::Unsupported,
                "fixture batch not supported",
            ));
        }
        Ok(refs.iter().map(mime).collect())
    }
    async fn fetch_batch_available(
        &self,
        refs: &[p::MessageRef],
        limit: u32,
    ) -> p::Result<Vec<Option<Vec<u8>>>> {
        if !self.missing.load(std::sync::atomic::Ordering::Relaxed) {
            return self
                .fetch_batch(refs, limit)
                .await
                .map(|bodies| bodies.into_iter().map(Some).collect());
        }
        self.batches
            .lock()
            .await
            .push((refs[0].folder.clone(), refs.iter().map(|r| r.uid).collect()));
        Ok(refs.iter().map(|r| (r.uid == 1).then(|| mime(r))).collect())
    }
    async fn fetch(&self, r: &p::MessageRef, _: u32) -> p::Result<Vec<u8>> {
        self.individual.lock().await.push((r.folder.clone(), r.uid));
        if self.missing.load(std::sync::atomic::Ordering::Relaxed) && r.uid < 90 {
            return Err(p::error(
                p::ErrorKind::StaleReference,
                "fixture UID unavailable",
            ));
        }
        Ok(mime(r))
    }
    async fn mutate(&self, _: &p::MessageRef, _: p::Mutation) -> p::Result<p::MutationResult> {
        panic!("warming must be read-only")
    }
    async fn wait_for_change(&self, _: &str, _: Duration) -> p::Result<bool> {
        unreachable!()
    }
    async fn submit(
        &self,
        _: &p::mime::PreparedMessage,
        _: &dyn p::SubmissionGate,
    ) -> p::SubmissionOutcome {
        panic!("warming must not send")
    }
    async fn reconcile_sent(&self, _: &str, _: &[u8]) -> p::Result<p::SentOutcome> {
        panic!("warming must not file")
    }
}

#[tokio::test]
async fn recent_reader_bodies_batch_sent_and_fall_back_for_archive_without_reading_old_mail() {
    let (_dir, app, _, a, _) = setup(0, 0).await;
    let provider = Arc::new(BodyProvider {
        account: a.id().into(),
        batches: Mutex::new(vec![]),
        individual: Mutex::new(vec![]),
        missing: Default::default(),
    });
    app.mail
        .providers
        .lock()
        .await
        .insert(a.id().into(), provider.clone());
    let mut rows = Vec::new();
    for folder in ["Sent", "Archive"] {
        rows.extend(
            app.mail
                .snapshot_page(&app.store, &a, folder, None)
                .await
                .unwrap()
                .rows,
        );
    }
    assert_eq!(rows.len(), 8);
    assert!(crate::sync::recent_bodies::tick(&app, &a).await.unwrap());
    assert!(!crate::sync::recent_bodies::tick(&app, &a).await.unwrap());
    let batches = provider.batches.lock().await.clone();
    assert_eq!(
        batches,
        vec![
            ("Archive".into(), vec![4, 1, 2]),
            ("Sent".into(), vec![1, 2])
        ]
    );
    let mut expected = vec![
        ("Archive".into(), 4),
        ("Archive".into(), 1),
        ("Archive".into(), 2),
        ("Sent".into(), 4),
    ];
    expected.sort();
    let calls = || async {
        let mut result = provider.individual.lock().await.clone();
        result.sort();
        result
    };
    assert_eq!(calls().await, expected);
    for row in rows {
        let (folder, uid) = row.subject.split_once(' ').unwrap();
        let cached = app.store.cached_content(&a, &row.id).await.unwrap();
        if uid == "3" {
            assert!(cached.is_none(), "older mail stays on demand");
        } else {
            assert!(cached.is_some());
            let opened = app.mail.content(&app.store, &a, &row.id).await.unwrap();
            assert_eq!(opened.text.trim(), format!("{folder} body {uid}"));
            assert!(
                opened.message.unread,
                "warming must not mark the message read"
            );
        }
    }
    assert_eq!(
        calls().await,
        expected,
        "opening a warmed message must not ask the provider"
    );
}

#[tokio::test]
async fn newly_synced_sent_reply_is_warmed_before_the_historical_sweep_finishes() {
    let (_dir, app, _, a, _) = setup(0, 0).await;
    let provider = Arc::new(BodyProvider {
        account: a.id().into(),
        batches: Mutex::new(vec![]),
        individual: Mutex::new(vec![]),
        missing: Default::default(),
    });
    app.mail
        .providers
        .lock()
        .await
        .insert(a.id().into(), provider.clone());
    let now = chrono::Utc::now();
    let sent = |uid, age, date_offset| {
        let reference = p::MessageRef {
            graph_id: None,
            account_id: a.id().into(),
            folder: "Sent".into(),
            uidvalidity: 1,
            uid,
        };
        p::Metadata {
            identity: p::Identity::Imap(reference.clone()),
            reference,
            gmail_thread_id: None,
            labels: vec![],
            seen: true,
            starred: false,
            size: 100,
            internal_date: (now - chrono::Duration::days(age)
                + chrono::Duration::seconds(date_offset))
            .format("%d-%b-%Y %H:%M:%S %z")
            .to_string(),
            headers: format!(
                "From: fixture@example.invalid\r\nSubject: Reply {uid}\r\nMessage-ID: <reply-{uid}@example.invalid>\r\n\r\n"
            )
            .into_bytes(),
        }
    };
    let history = app
        .mail
        .ingest_metadata(
            &app.store,
            &a,
            "Sent",
            1,
            (1..=30).map(|uid| sent(uid, i64::from(uid), 0)).collect(),
        )
        .await
        .unwrap();
    let oldest = history.iter().find(|m| m.subject == "Reply 30").unwrap();
    let warm = || async { crate::sync::recent_bodies::tick(&app, &a).await.unwrap() };
    let (store, account) = (&app.store, &a);
    let is_cached =
        |id: String| async move { store.cached_content(account, &id).await.unwrap().is_some() };
    assert!(warm().await);
    assert!(
        !is_cached(oldest.id.clone()).await,
        "backfill still has a second page"
    );

    let fresh = app
        .mail
        .ingest_metadata(&app.store, &a, "Sent", 1, vec![sent(31, 0, 0)])
        .await
        .unwrap()
        .remove(0);
    assert!(!is_cached(fresh.id.clone()).await);
    assert!(warm().await);
    assert!(is_cached(fresh.id.clone()).await);
    assert!(
        !is_cached(oldest.id.clone()).await,
        "fresh mail went ahead of history"
    );
    let before_open = provider.individual.lock().await.clone();
    let opened = app.mail.content(&app.store, &a, &fresh.id).await.unwrap();
    assert_eq!(opened.text.trim(), "Sent body 31");
    assert_eq!(
        *provider.individual.lock().await,
        before_open,
        "opening stays local"
    );

    let another = app
        .mail
        .ingest_metadata(&app.store, &a, "Sent", 1, vec![sent(32, 0, 1)])
        .await
        .unwrap()
        .remove(0);
    assert!(warm().await);
    assert!(
        is_cached(oldest.id.clone()).await,
        "another arrival cannot starve the backfill"
    );
    assert!(!is_cached(another.id.clone()).await);
    assert!(warm().await);
    assert!(is_cached(another.id.clone()).await);
}

#[tokio::test]
async fn misses_use_one_batch_then_durable_individual_backoff_without_blocking_fresh_mail() {
    use std::sync::atomic::Ordering;
    let (_dir, app, _, a, _) = setup(0, 0).await;
    let provider = Arc::new(BodyProvider {
        account: a.id().into(),
        batches: Mutex::new(vec![]),
        individual: Mutex::new(vec![]),
        missing: true.into(),
    });
    app.mail
        .providers
        .lock()
        .await
        .insert(a.id().into(), provider.clone());
    let now = chrono::Utc::now();
    let metadata = |uid, age| {
        let reference = p::MessageRef {
            graph_id: None,
            account_id: a.id().into(),
            folder: "Sent".into(),
            uidvalidity: 1,
            uid,
        };
        p::Metadata {
            identity: p::Identity::Imap(reference.clone()),
            reference,
            gmail_thread_id: None,
            labels: vec![],
            seen: false,
            starred: false,
            size: 100,
            internal_date: (now - chrono::Duration::days(age))
                .format("%d-%b-%Y %H:%M:%S %z")
                .to_string(),
            headers: format!(
                "From: fixture@example.invalid\r\nSubject: Message {uid}\r\nMessage-ID: <{uid}@example.invalid>\r\n\r\n"
            ).into_bytes(),
        }
    };
    let messages = app
        .mail
        .ingest_metadata(
            &app.store,
            &a,
            "Sent",
            1,
            (1..=12).map(|uid| metadata(uid, i64::from(uid))).collect(),
        )
        .await
        .unwrap();
    let (app_ref, account) = (&app, &a);
    let warm = |seconds| async move {
        crate::sync::recent_bodies::tick_at(
            app_ref,
            account,
            now + chrono::Duration::seconds(seconds),
        )
        .await
        .unwrap()
    };
    assert!(
        warm(0).await,
        "retain a valid body even if its siblings miss"
    );
    assert_eq!(provider.individual.lock().await.len(), 4);
    assert_eq!(provider.batches.lock().await.len(), 1);
    let sibling = messages.iter().find(|m| m.subject == "Message 1").unwrap();
    assert!(app
        .store
        .cached_content(&a, &sibling.id)
        .await
        .unwrap()
        .is_some());

    // Every tick reloads its durable progress; candidates outside the first
    // four single-fetch slots must not enter the same batch again.
    let fresh = app
        .mail
        .ingest_metadata(&app.store, &a, "Sent", 1, vec![metadata(90, 0)])
        .await
        .unwrap()
        .remove(0);
    assert!(warm(1).await);
    assert!(app
        .store
        .cached_content(&a, &fresh.id)
        .await
        .unwrap()
        .is_some());
    for seconds in 2..12 {
        warm(seconds).await;
    }
    assert_eq!(provider.batches.lock().await.len(), 1);
    let calls = provider.individual.lock().await.clone();
    for uid in 2..=12 {
        assert_eq!(
            calls
                .iter()
                .filter(|(_, observed)| *observed == uid)
                .count(),
            1
        );
    }
    assert!(calls.iter().any(|(_, uid)| *uid == 90));

    let old = messages.iter().find(|m| m.subject == "Message 2").unwrap();
    provider.missing.store(false, Ordering::Relaxed);
    // Backoff is private to the warming worker, not a negative cache for reads.
    let opened = app.mail.content(&app.store, &a, &old.id).await.unwrap();
    assert_eq!(opened.text.trim(), "Sent body 2");
    let before_deadline = provider.individual.lock().await.len();
    warm(899).await;
    assert_eq!(provider.individual.lock().await.len(), before_deadline);
    assert!(warm(932).await);
    assert_eq!(
        provider.batches.lock().await.len(),
        1,
        "retry uses singles, not batches"
    );
    let recovered = messages.iter().find(|m| m.subject == "Message 3").unwrap();
    assert!(app
        .store
        .cached_content(&a, &recovered.id)
        .await
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn gmail_first_stale_reference_waits_for_backoff_or_a_fresh_label() {
    let (_dir, app, _, a, _) = setup(0, 0).await;
    let provider = Arc::new(BodyProvider {
        account: a.id().into(),
        batches: Mutex::new(vec![]),
        individual: Mutex::new(vec![]),
        missing: true.into(),
    });
    app.mail
        .providers
        .lock()
        .await
        .insert(a.id().into(), provider.clone());
    let now = chrono::Utc::now();
    let metadata = |folder: &str, uid, message_id| {
        p::Metadata {
        reference: p::MessageRef {
            graph_id: None,
            account_id: a.id().into(),
            folder: folder.into(),
            uidvalidity: 1,
            uid,
        },
        identity: p::Identity::Gmail {
            account_id: a.id().into(),
            message_id,
        },
        gmail_thread_id: None,
        labels: vec![],
        seen: false,
        starred: false,
        size: 100,
        internal_date: (now - chrono::Duration::days(1))
            .format("%d-%b-%Y %H:%M:%S %z")
            .to_string(),
        headers: format!(
            "From: fixture@example.invalid\r\nSubject: Message {message_id}\r\nMessage-ID: <{message_id}@example.invalid>\r\n\r\n"
        ).into_bytes(),
    }
    };
    let messages = app
        .mail
        .ingest_metadata(
            &app.store,
            &a,
            "INBOX",
            1,
            vec![metadata("INBOX", 1, 101), metadata("INBOX", 2, 102)],
        )
        .await
        .unwrap();
    let stale = messages
        .iter()
        .find(|m| m.provider_id == "gmail:102")
        .unwrap();
    let healthy = messages
        .iter()
        .find(|m| m.provider_id == "gmail:101")
        .unwrap();

    assert!(crate::sync::recent_bodies::tick_at(&app, &a, now)
        .await
        .unwrap());
    assert!(app
        .store
        .cached_content(&a, &healthy.id)
        .await
        .unwrap()
        .is_some());
    assert_eq!(*provider.individual.lock().await, [("INBOX".into(), 2)]);
    let cutoff = dakia_storage::recent_body_cutoff(now);
    let at = now.timestamp();
    // The failed fetch itself creates a Gmail guard. That is not a new
    // provider observation and must not cancel the 15-minute backoff.
    assert!(app
        .store
        .recent_cache_rows(&a, &cutoff, None, false, at + 1)
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        app.store
            .recent_cache_rows(&a, &cutoff, None, false, at + 900)
            .await
            .unwrap()[0]
            .message
            .id,
        stale.id
    );

    let observed = app
        .mail
        .ingest_metadata_at(
            &app.store,
            &a,
            "All Mail",
            1,
            vec![metadata("All Mail", 90, 102)],
            chrono::Utc::now().timestamp_micros(),
        )
        .await
        .unwrap();
    assert_eq!(observed[0].id, stale.id);
    assert_eq!(
        app.store
            .recent_cache_rows(&a, &cutoff, None, false, at + 2)
            .await
            .unwrap()[0]
            .message
            .id,
        stale.id
    );
    let warmed = crate::sync::recent_bodies::tick_at(&app, &a, now + chrono::Duration::seconds(2))
        .await
        .unwrap();
    // Depending on the keyset tie-break, the next turn may wrap the cursor.
    assert!(
        warmed
            || crate::sync::recent_bodies::tick_at(&app, &a, now + chrono::Duration::seconds(3))
                .await
                .unwrap()
    );
    let content = app
        .store
        .cached_content(&a, &stale.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(content.text.trim(), "All Mail body 90");
    assert_eq!(provider.batches.lock().await.len(), 1);
    assert_eq!(
        *provider.individual.lock().await,
        [("INBOX".into(), 2), ("All Mail".into(), 90)]
    );
}
