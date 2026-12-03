use super::*;
use std::time::Duration;

#[tokio::test]
async fn foreground_bodies_reuse_a_connection_independent_of_background_and_idle() {
    use crate::test_common::{command, credentials, imap_login, Fixture};
    let f = Fixture::new().await;
    let provider = ImapProvider::new(f.config(Security::Tls), credentials())
        .unwrap()
        .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
        .unwrap();
    let _background = provider.lane.lock().await;
    let _idle = provider.idle_lane.lock().await;
    let task = tokio::spawn(async move {
        let mut w = f.accept(false, false).await;
        imap_login(&mut w, false).await;
        for uid in [9, 10] {
            command(
                &mut w,
                "EXAMINE \"INBOX\"",
                "* OK [UIDVALIDITY 17] valid\r\n$TAG OK selected\r\n",
            )
            .await;
            command(
                &mut w,
                &format!("UID FETCH {uid} (UID RFC822.SIZE)"),
                &format!("* 1 FETCH (UID {uid} RFC822.SIZE 3)\r\n$TAG OK size\r\n"),
            )
            .await;
            command(
                &mut w,
                &format!("UID FETCH {uid} (UID BODY.PEEK[]<0.1025>)"),
                &format!("* 1 FETCH (UID {uid} BODY[]<0> {{3}}\r\none)\r\n$TAG OK body\r\n"),
            )
            .await;
        }
    });
    for uid in [9, 10] {
        let reference = MessageRef {
            graph_id: None,
            account_id: "fixture-account".into(),
            folder: "INBOX".into(),
            uidvalidity: 17,
            uid,
        };
        let body = tokio::time::timeout(
            Duration::from_secs(1),
            provider.fetch_foreground(&reference, 1024),
        )
        .await
        .expect("opening a body must not wait for background work")
        .unwrap();
        assert_eq!(body, b"one");
    }
    task.await.unwrap();
    provider.retire();
    let reference = MessageRef {
        graph_id: None,
        account_id: "fixture-account".into(),
        folder: "INBOX".into(),
        uidvalidity: 17,
        uid: 9,
    };
    assert_eq!(
        provider
            .fetch_foreground(&reference, 1024)
            .await
            .unwrap_err()
            .kind,
        ErrorKind::Authentication
    );
}

#[tokio::test]
async fn foreground_queue_is_bounded_and_checks_account_before_checkout() {
    let f = crate::test_common::Fixture::new().await;
    let mut config = f.config(Security::Tls);
    config.timeout = Duration::from_millis(20);
    let provider = ImapProvider::new(config, crate::test_common::credentials()).unwrap();
    let _reader = provider.read_lane.lock().await;
    let mut reference = MessageRef {
        graph_id: None,
        account_id: "other-account".into(),
        folder: "INBOX".into(),
        uidvalidity: 17,
        uid: 9,
    };
    assert_eq!(
        provider
            .fetch_foreground(&reference, 1024)
            .await
            .unwrap_err()
            .kind,
        ErrorKind::InvalidInput
    );
    reference.account_id = "fixture-account".into();
    let error = tokio::time::timeout(
        Duration::from_secs(1),
        provider.fetch_foreground(&reference, 1024),
    )
    .await
    .unwrap()
    .unwrap_err();
    assert_eq!(error.message, "IMAP operation deadline exceeded");
    drop(_reader);
    let mut authentication = provider
        .connection_backoff
        .begin("fixture-account")
        .unwrap();
    assert_eq!(
        provider
            .fetch_foreground(&reference, 1024)
            .await
            .unwrap_err()
            .message,
        "IMAP operation deadline exceeded"
    );
    let reader = provider.fetch_foreground(&reference, 1024);
    tokio::pin!(reader);
    tokio::select! {
        _ = &mut reader => panic!("reader must wait for the active handshake"),
        _ = tokio::time::sleep(Duration::from_millis(10)) => {},
    }
    provider.retire();
    authentication.finished(&Ok::<_, crate::ProviderError>(()));
    drop(authentication);
    assert_eq!(reader.await.unwrap_err().kind, ErrorKind::Authentication);
    assert!(
        tokio::time::timeout(Duration::from_millis(20), f.listener.accept())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn cancelling_a_foreground_body_discards_its_stream_before_the_next_read() {
    use crate::test_common::{command, credentials, imap_login, line, Fixture};
    let f = Fixture::new().await;
    let provider = ImapProvider::new(f.config(Security::Tls), credentials())
        .unwrap()
        .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
        .unwrap();
    let started = std::sync::Arc::new(tokio::sync::Notify::new());
    let signal = started.clone();
    let task = tokio::spawn(async move {
        for cancelled in [true, false] {
            let (tcp, _) = f.listener.accept().await.unwrap();
            let mut w = BufReader::new(f.acceptor.accept(tcp).await.unwrap());
            imap_login(&mut w, false).await;
            command(
                &mut w,
                "EXAMINE \"INBOX\"",
                "* OK [UIDVALIDITY 17] valid\r\n$TAG OK selected\r\n",
            )
            .await;
            command(
                &mut w,
                "UID FETCH 9 (UID RFC822.SIZE)",
                "* 1 FETCH (UID 9 RFC822.SIZE 3)\r\n$TAG OK size\r\n",
            )
            .await;
            if cancelled {
                assert!(line(&mut w).await.contains("UID BODY.PEEK[]"));
                signal.notify_one();
                let result = w.read(&mut [0u8; 1]).await;
                assert!(result.is_err() || result.unwrap() == 0);
            } else {
                command(
                    &mut w,
                    "UID FETCH 9 (UID BODY.PEEK[]<0.1025>)",
                    "* 1 FETCH (UID 9 BODY[]<0> {3}\r\none)\r\n$TAG OK body\r\n",
                )
                .await;
            }
        }
    });
    let reference = MessageRef {
        graph_id: None,
        account_id: "fixture-account".into(),
        folder: "INBOX".into(),
        uidvalidity: 17,
        uid: 9,
    };
    {
        let request = provider.fetch_foreground(&reference, 1024);
        tokio::pin!(request);
        tokio::select! {
            result = &mut request => panic!("the first body must still be stalled: {result:?}"),
            _ = started.notified() => {},
            _ = tokio::time::sleep(Duration::from_secs(2)) => panic!("fixture did not receive the first body request"),
        }
    }
    assert_eq!(
        tokio::time::timeout(
            Duration::from_secs(2),
            provider.fetch_foreground(&reference, 1024)
        )
        .await
        .unwrap()
        .unwrap(),
        b"one"
    );
    task.await.unwrap();
}

#[tokio::test]
async fn queue_wait_counts_toward_every_imap_operation_deadline() {
    let endpoint = Endpoint {
        host: "must-not-connect.invalid".into(),
        port: 993,
        security: Security::Tls,
    };
    let config = Config {
        account_id: "owned".into(),
        primary_address: "sender@example.test".into(),
        kind: ProviderKind::Imap,
        imap: endpoint.clone(),
        smtp: endpoint,
        timeout: Duration::from_millis(10),
        full_imap_exposure_confirmed: false,
        folders: FolderMapping::default(),
    };
    let provider = ImapProvider::new(
        config,
        Credentials {
            username: "private-user".into(),
            password: "private-password".into(),
        },
    )
    .unwrap();
    let reference = MessageRef {
        graph_id: None,
        account_id: "owned".into(),
        folder: "INBOX".into(),
        uidvalidity: 1,
        uid: 1,
    };
    let _guard = provider.lane.lock().await;
    let _idle_guard = provider.idle_lane.lock().await;
    // Holding both lanes means no network or credentials can be used. The
    // outer timeout makes the old unbounded lock wait fail deterministically.
    tokio::time::timeout(Duration::from_secs(1), async {
        assert_eq!(
            provider.probe().await.unwrap_err().kind,
            ErrorKind::Retryable
        );
        assert_eq!(
            provider
                .scan("INBOX", &Search::default(), None, 1)
                .await
                .unwrap_err()
                .kind,
            ErrorKind::Retryable
        );
        assert_eq!(
            provider.fetch(&reference, 1024).await.unwrap_err().kind,
            ErrorKind::Retryable
        );
        let error = provider
            .mutate(&reference, Mutation::Archive)
            .await
            .unwrap_err();
        assert_eq!(error.kind, ErrorKind::Retryable);
        // Even a deadline exhausted wholly in queue keeps its reason. The
        // retryable outcome also proves no write reached IMAP.
        assert_eq!(error.message, "IMAP operation deadline exceeded");
        let raw =
            b"From: sender@example.test\r\nMessage-ID: <stable@example.test>\r\n\r\nSynthetic\r\n";
        assert_eq!(
            provider
                .reconcile_sent("<stable@example.test>", raw)
                .await
                .unwrap_err()
                .kind,
            ErrorKind::Uncertain
        );
        assert_eq!(
            provider
                .wait_for_change("INBOX", Duration::from_secs(1))
                .await
                .unwrap_err()
                .kind,
            ErrorKind::Retryable
        );
    })
    .await
    .expect("queue acquisition must be bounded, not just socket work");
}

#[tokio::test]
async fn queued_user_actions_that_never_acquire_a_connection_are_safe_to_retry() {
    let endpoint = Endpoint {
        host: "must-not-connect.invalid".into(),
        port: 993,
        security: Security::Tls,
    };
    let provider = ImapProvider::new(
        Config {
            account_id: "owned".into(),
            primary_address: "fixture@example.test".into(),
            kind: ProviderKind::Imap,
            imap: endpoint.clone(),
            smtp: endpoint,
            timeout: Duration::from_millis(10),
            full_imap_exposure_confirmed: false,
            folders: FolderMapping::default(),
        },
        Credentials {
            username: "fixture".into(),
            password: "fixture-only".into(),
        },
    )
    .unwrap();
    let reference = MessageRef {
        graph_id: None,
        account_id: "owned".into(),
        folder: "INBOX".into(),
        uidvalidity: 1,
        uid: 1,
    };
    // Simulate background work holding the account command lane. No socket can
    // be opened and no provider command can have been written by these actions.
    let _background = provider.lane.lock().await;
    let kinds = tokio::time::timeout(Duration::from_secs(1), async {
        let mut kinds = Vec::new();
        for action in [
            Mutation::Seen(true),
            Mutation::Starred(true),
            Mutation::Archive,
            Mutation::Trash,
        ] {
            kinds.push(provider.mutate(&reference, action).await.unwrap_err().kind);
        }
        kinds
    })
    .await
    .expect("queue contention must remain bounded");
    assert_eq!(
        kinds,
        vec![ErrorKind::Retryable; 4],
        "a pre-write queue timeout must not tell the user their mail action might have happened"
    );
}

use crate::test_common as connection_fixture;

#[tokio::test]
async fn failed_handshake_suppresses_both_lanes_then_clean_read_restores_pooling() {
    use connection_fixture::{command, credentials, imap_login, Fixture};
    let f = Fixture::new().await;
    let provider = ImapProvider::new(f.config(Security::Tls), credentials())
        .unwrap()
        .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
        .unwrap();
    let task = tokio::spawn(async move {
        // One failed TLS handshake. Keep listening so any unwanted retry is
        // observable as an extra accept rather than hidden by connection refusal.
        let (socket, _) = f.listener.accept().await.unwrap();
        drop(socket);
        f
    });
    assert!(provider.probe().await.is_err());
    let f = task.await.unwrap();
    for _ in 0..20 {
        let reference = MessageRef {
            graph_id: None,
            account_id: "fixture-account".into(),
            folder: "INBOX".into(),
            uidvalidity: 17,
            uid: 9,
        };
        let (folders, head, idle, reader) = tokio::join!(
            provider.probe(),
            provider.head("INBOX", None),
            provider.wait_for_change("INBOX", Duration::from_secs(1)),
            provider.fetch_foreground(&reference, 1024),
        );
        for failure in [
            folders.unwrap_err(),
            head.unwrap_err(),
            idle.unwrap_err(),
            reader.unwrap_err(),
        ] {
            assert_eq!(failure.message, "IMAP reconnect cooling down");
        }
    }
    assert!(
        tokio::time::timeout(Duration::from_millis(30), f.listener.accept())
            .await
            .is_err()
    );
    // Advance only the private test clock boundary, not the provider instance.
    provider.connection_backoff.expire();
    let task = tokio::spawn(async move {
        let mut w = f.accept(false, false).await;
        imap_login(&mut w, false).await;
        command(
            &mut w,
            "CAPABILITY",
            "* CAPABILITY IMAP4rev1\r\n$TAG OK caps\r\n",
        )
        .await;
        command(
            &mut w,
            "LIST \"\" *",
            "* LIST () \"/\" \"INBOX\"\r\n$TAG OK list\r\n",
        )
        .await;
        // Second probe uses the same authenticated socket and cached capabilities.
        command(
            &mut w,
            "LIST \"\" *",
            "* LIST () \"/\" \"INBOX\"\r\n$TAG OK list\r\n",
        )
        .await;
    });
    assert_eq!(provider.probe().await.unwrap().folders.len(), 1);
    assert_eq!(provider.probe().await.unwrap().folders.len(), 1);
    task.await.unwrap();
}

#[tokio::test]
async fn cancelled_handshake_keeps_cooldown_without_holding_connection_gate() {
    use connection_fixture::{credentials, Fixture};
    let f = Fixture::new().await;
    let provider = ImapProvider::new(f.config(Security::Tls), credentials()).unwrap();
    // No TLS response: cancel the connect future itself before its own deadline.
    assert!(
        tokio::time::timeout(Duration::from_millis(20), provider.probe())
            .await
            .is_err()
    );
    assert_eq!(
        provider.probe().await.unwrap_err().message,
        "IMAP reconnect cooling down"
    );
    provider.connection_backoff.expire();
    assert!(
        tokio::time::timeout(Duration::from_millis(20), provider.probe())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn arrival_connection_is_bounded_reused_and_independent_of_archive_backfill_and_reader() {
    use crate::test_common::{command, credentials, imap_login, Fixture};
    let f = Fixture::new().await;
    let provider = ImapProvider::new(f.config(Security::Tls), credentials())
        .unwrap()
        .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
        .unwrap();
    let background = provider.lane.lock().await;
    let reader = provider.read_lane.lock().await;
    let idle = provider.idle_lane.lock().await;
    let server = tokio::spawn(async move {
        let mut wire = f.accept(false, false).await;
        imap_login(&mut wire, false).await;
        for (epoch, query) in [
            (17, Some("UID SEARCH ALL")),
            (17, None),
            (18, Some("UID SEARCH ALL")),
        ] {
            command(
                &mut wire,
                "EXAMINE \"INBOX\"",
                &format!("* OK [UIDVALIDITY {epoch}] epoch\r\n* OK [UIDNEXT 1] next\r\n$TAG OK examined\r\n"),
            )
            .await;
            if let Some(query) = query {
                command(&mut wire, query, "* SEARCH\r\n$TAG OK found\r\n").await;
            }
        }
        // There is no second accept: all three reads reuse this socket.
        // On unchanged UIDVALIDITY the second read must skip UID SEARCH.
    });
    let mut checkpoint = None;
    for epoch in [17, 17, 18] {
        let page = tokio::time::timeout(
            Duration::from_secs(2),
            provider.head("INBOX", checkpoint.as_ref()),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(page.rows.is_empty());
        assert_eq!(page.checkpoint.uidvalidity, epoch);
        checkpoint = Some(page.checkpoint);
    }
    drop((background, reader, idle));
    server.await.unwrap();
    let arrival = provider.arrival_lane.lock().await;
    assert!(arrival.is_some());
    drop(arrival);
    provider.retire();
    assert!(provider.arrival_lane.lock().await.is_none());
}

#[tokio::test]
async fn stale_and_inexact_bodies_do_not_discard_clean_sessions_or_good_batch_siblings() {
    use crate::test_common::{command, credentials, imap_login, Fixture};
    let f = Fixture::new().await;
    let provider = ImapProvider::new(f.config(Security::Tls), credentials())
        .unwrap()
        .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
        .unwrap();
    let task = tokio::spawn(async move {
        let mut wire = f.accept(false, false).await;
        imap_login(&mut wire, false).await;
        for epoch in [18, 17] {
            command(
                &mut wire,
                "EXAMINE \"INBOX\"",
                &format!("* OK [UIDVALIDITY {epoch}] valid\r\n$TAG OK examined\r\n"),
            )
            .await;
        }
        command(&mut wire, "UID FETCH 9,10,11,12 (UID RFC822.SIZE)",
            "* 1 FETCH (UID 9 RFC822.SIZE 3)\r\n* 2 FETCH (UID 10 RFC822.SIZE 70000)\r\n* 3 FETCH (UID 11 RFC822.SIZE 4)\r\n$TAG OK sizes\r\n").await;
        command(&mut wire, "UID FETCH 9,11 (UID BODY.PEEK[]<0.65537>)",
            "* 1 FETCH (UID 9 BODY[]<0> {3}\r\none)\r\n* 3 FETCH (UID 11 BODY[]<0> {2}\r\nno)\r\n$TAG OK bodies\r\n").await;
    });
    let refs: Vec<_> = (9..=12)
        .map(|uid| MessageRef {
            graph_id: None,
            account_id: "fixture-account".into(),
            folder: "INBOX".into(),
            uidvalidity: 17,
            uid,
        })
        .collect();
    assert_eq!(
        provider.fetch(&refs[0], 1024).await.unwrap_err().kind,
        ErrorKind::StaleReference
    );
    assert_eq!(
        provider
            .fetch_batch_available(&refs, 4 * 1024 * 1024)
            .await
            .unwrap(),
        vec![Some(b"one".to_vec()), None, None, None]
    );
    task.await.unwrap();
}
