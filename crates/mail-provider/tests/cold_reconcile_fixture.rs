//! Cold-page acquisition remains bounded and read-only; no real accounts.
mod common;
use common::*;
use dakia_mail_provider::{imap::ImapProvider, *};

struct Unknown;
#[async_trait::async_trait]
impl MetadataLookup for Unknown {
    async fn identity_known(&self, _: &Identity) -> Result<bool> {
        Ok(false)
    }
    async fn reference_known(&self, _: &MessageRef) -> Result<bool> {
        Ok(false)
    }
}
fn sequence(uids: &[u32]) -> String {
    uids.iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",")
}
fn observations(uids: &[u32], headers: bool) -> String {
    let mut out = String::new();
    for uid in uids {
        let mut fields = format!(
            "UID {uid} FLAGS (\\Seen) X-GM-MSGID {uid} X-GM-THRID 999 X-GM-LABELS (\\Inbox)"
        );
        if headers {
            let h = format!("From: synthetic@example.test\r\nSubject: fixture {uid}\r\n\r\n");
            fields += &format!(" RFC822.SIZE 100 INTERNALDATE \"29-Oct-2026 00:00:00 +0000\" BODY[HEADER]<0> {{{}}}\r\n{h}", h.len());
        }
        out += &format!("* 1 FETCH ({fields})\r\n");
    }
    out
}

#[tokio::test]
async fn cold_page_skips_repeated_discovery_but_failure_never_returns_checkpoint() {
    for fail_second_chunk in [false, true] {
        let f = Fixture::new().await;
        let mut config = f.config(Security::Tls);
        config.kind = ProviderKind::Gmail;
        let p = ImapProvider::new(config, credentials())
            .unwrap()
            .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
            .unwrap();
        let server = tokio::spawn(async move {
            let mut w = f.accept(false, false).await;
            imap_login(&mut w, false).await;
            command(
                &mut w,
                "CAPABILITY",
                "* CAPABILITY IMAP4rev1 CONDSTORE X-GM-EXT-1\r\n$TAG OK done\r\n",
            )
            .await;
            command(
                &mut w,
                "EXAMINE \"INBOX\" (CONDSTORE)",
                "* OK [UIDVALIDITY 17] epoch\r\n* OK [HIGHESTMODSEQ 90] high\r\n$TAG OK done\r\n",
            )
            .await;
            let uids: Vec<u32> = (1..=100).rev().collect();
            command(
                &mut w,
                "UID SEARCH ALL",
                &format!(
                    "* SEARCH {}\r\n$TAG OK done\r\n",
                    uids.iter()
                        .map(u32::to_string)
                        .collect::<Vec<_>>()
                        .join(" ")
                ),
            )
            .await;
            let first = &uids[..50];
            command(
                &mut w,
                &format!(
                    "UID FETCH {} (UID FLAGS X-GM-MSGID X-GM-LABELS)",
                    sequence(first)
                ),
                &format!("{}$TAG OK done\r\n", observations(first, false)),
            )
            .await;
            let full = |uids: &[u32]| {
                format!("UID FETCH {} (UID FLAGS RFC822.SIZE INTERNALDATE X-GM-MSGID X-GM-THRID X-GM-LABELS BODY.PEEK[HEADER]<0.65536>)", sequence(uids))
            };
            command(
                &mut w,
                &full(first),
                &format!("{}$TAG OK done\r\n", observations(first, true)),
            )
            .await;
            // The second chunk must go directly to full metadata, not another
            // mutable discovery. Partial output followed by NO fails closed.
            let second = &uids[50..];
            let terminal = if fail_second_chunk {
                "$TAG NO [LIMIT] throttled\r\n"
            } else {
                "$TAG OK done\r\n"
            };
            command(
                &mut w,
                &full(second),
                &format!("{}{terminal}", observations(second, true)),
            )
            .await;
        });
        let result = p.reconcile("INBOX", None, 100, &Unknown, None).await;
        if fail_second_chunk {
            assert!(matches!(result, Err(e) if e.kind == ErrorKind::Retryable));
        } else {
            let page = result.unwrap();
            assert_eq!(page.rows.len(), 100);
            assert!(page.next.is_none());
            assert!(!page.full_coverage);
            assert_eq!(page.checkpoint.unwrap().modseq, 90);
            assert!(page.rows.iter().all(|m| matches!(m, MetadataChange::New(m) if m.seen && m.gmail_thread_id == Some(999) && !m.headers.is_empty())));
        }
        drop(p);
        server.await.unwrap();
    }
}

#[tokio::test]
async fn generic_cold_page_fetches_headers_once_per_chunk_and_fails_closed() {
    for fail_second_chunk in [false, true] {
        let f = Fixture::new().await;
        let mut config = f.config(Security::Tls);
        config.kind = ProviderKind::Imap;
        let p = ImapProvider::new(config, credentials())
            .unwrap()
            .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
            .unwrap();
        let server = tokio::spawn(async move {
            let mut w = f.accept(false, false).await;
            imap_login(&mut w, false).await;
            command(
                &mut w,
                "CAPABILITY",
                "* CAPABILITY IMAP4rev1\r\n$TAG OK done\r\n",
            )
            .await;
            command(
                &mut w,
                "EXAMINE \"INBOX\"",
                "* OK [UIDVALIDITY 17] epoch\r\n$TAG OK done\r\n",
            )
            .await;
            let uids: Vec<u32> = (1..=100).rev().collect();
            command(
                &mut w,
                "UID SEARCH ALL",
                &format!(
                    "* SEARCH {}\r\n$TAG OK done\r\n",
                    sequence(&uids).replace(',', " ")
                ),
            )
            .await;
            for (index, chunk) in uids.chunks(50).enumerate() {
                let terminal = if index == 1 && fail_second_chunk {
                    "$TAG NO [LIMIT] throttled\r\n"
                } else {
                    "$TAG OK done\r\n"
                };
                command(&mut w, &format!("UID FETCH {} (UID FLAGS RFC822.SIZE INTERNALDATE BODY.PEEK[HEADER]<0.65536>)", sequence(chunk)), &format!("{}{terminal}", observations(chunk, true))).await;
            }
        });
        let result = p.reconcile("INBOX", None, 100, &Unknown, None).await;
        if fail_second_chunk {
            assert!(matches!(result, Err(e) if e.kind == ErrorKind::Retryable));
        } else {
            let page = result.unwrap();
            assert_eq!(page.rows.len(), 100);
            assert!(page.next.is_none() && page.checkpoint.is_none());
            assert!(page.rows.iter().all(
                |row| matches!(row, MetadataChange::New(m) if m.seen && !m.headers.is_empty())
            ));
        }
        drop(p);
        server.await.unwrap();
    }
}

struct Mixed;
#[async_trait::async_trait]
impl MetadataLookup for Mixed {
    async fn identity_known(&self, identity: &Identity) -> Result<bool> {
        Ok(matches!(identity, Identity::Imap(r) if r.uid == 2))
    }
    async fn reference_known(&self, _: &MessageRef) -> Result<bool> {
        Ok(false)
    }
}
#[tokio::test]
async fn generic_mixed_page_reuses_known_headers_and_discovers_missing_headers() {
    let f = Fixture::new().await;
    let mut config = f.config(Security::Tls);
    config.kind = ProviderKind::Imap;
    let p = ImapProvider::new(config, credentials())
        .unwrap()
        .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
        .unwrap();
    let server = tokio::spawn(async move {
        let mut w = f.accept(false, false).await;
        imap_login(&mut w, false).await;
        command(
            &mut w,
            "CAPABILITY",
            "* CAPABILITY IMAP4rev1\r\n$TAG OK done\r\n",
        )
        .await;
        command(
            &mut w,
            "EXAMINE \"INBOX\"",
            "* OK [UIDVALIDITY 17] epoch\r\n$TAG OK done\r\n",
        )
        .await;
        command(&mut w, "UID SEARCH ALL", "* SEARCH 1 2\r\n$TAG OK done\r\n").await;
        command(
            &mut w,
            "UID FETCH 2,1 (UID FLAGS)",
            &format!("{}$TAG OK done\r\n", observations(&[2, 1], false)),
        )
        .await;
        command(
            &mut w,
            "UID FETCH 1 (UID FLAGS RFC822.SIZE INTERNALDATE BODY.PEEK[HEADER]<0.65536>)",
            &format!("{}$TAG OK done\r\n", observations(&[1], true)),
        )
        .await;
    });
    let page = p.reconcile("INBOX", None, 100, &Mixed, None).await.unwrap();
    assert_eq!(page.rows.len(), 2);
    assert!(page
        .rows
        .iter()
        .any(|m| matches!(m, MetadataChange::Mutable(m) if m.reference.uid == 2 && m.seen)));
    assert!(page.rows.iter().any(
        |m| matches!(m, MetadataChange::New(m) if m.reference.uid == 1 && !m.headers.is_empty())
    ));
    drop(p);
    server.await.unwrap();
}

#[tokio::test]
async fn bounded_uid_search_keeps_dense_continuation_and_falls_back_for_sparse_end() {
    for sparse in [false, true] {
        let f = Fixture::new().await;
        let mut config = f.config(Security::Tls);
        config.kind = ProviderKind::Imap;
        let p = ImapProvider::new(config, credentials())
            .unwrap()
            .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
            .unwrap();
        let server = tokio::spawn(async move {
            let mut w = f.accept(false, false).await;
            imap_login(&mut w, false).await;
            command(
                &mut w,
                "CAPABILITY",
                "* CAPABILITY IMAP4rev1\r\n$TAG OK done\r\n",
            )
            .await;
            command(
                &mut w,
                "EXAMINE \"INBOX\"",
                "* OK [UIDVALIDITY 17] epoch\r\n$TAG OK done\r\n",
            )
            .await;
            let candidates: Vec<u32> = if sparse {
                vec![999]
            } else {
                (777..=1800).collect()
            };
            command(
                &mut w,
                "UID SEARCH ALL UID 777:1800",
                &format!(
                    "* SEARCH {}\r\n$TAG OK done\r\n",
                    sequence(&candidates).replace(',', " ")
                ),
            )
            .await;
            let uids: Vec<u32> = if sparse {
                command(
                    &mut w,
                    "UID SEARCH ALL UID 1:1800",
                    "* SEARCH 7 999\r\n$TAG OK done\r\n",
                )
                .await;
                vec![999, 7]
            } else {
                (1781..=1800).rev().collect()
            };
            command(
                &mut w,
                &format!(
                    "UID FETCH {} (UID FLAGS RFC822.SIZE INTERNALDATE BODY.PEEK[HEADER]<0.65536>)",
                    sequence(&uids)
                ),
                &format!("{}$TAG OK done\r\n", observations(&uids, true)),
            )
            .await;
        });
        let token = PageToken {
            graph_next: None,
            account_id: "fixture-account".into(),
            folder: "INBOX".into(),
            uidvalidity: 17,
            upper_uid: 2000,
            before_uid: 1801,
            query: Search::default(),
            modseq: None,
        };
        let page = p
            .reconcile("INBOX", Some(&token), 20, &Unknown, None)
            .await
            .unwrap();
        assert_eq!(page.rows.len(), if sparse { 2 } else { 20 });
        if sparse {
            assert!(page.next.is_none());
        } else {
            assert_eq!(page.next.unwrap().before_uid, 1781);
        }
        drop(p);
        server.await.unwrap();
    }
}

struct Known;
#[async_trait::async_trait]
impl MetadataLookup for Known {
    async fn identity_known(&self, _: &Identity) -> Result<bool> {
        Ok(true)
    }
    async fn reference_known(&self, _: &MessageRef) -> Result<bool> {
        Ok(true)
    }
}

fn search_reply(uids: &[u32]) -> String {
    format!(
        "* SEARCH{}\r\n$TAG OK done\r\n",
        if uids.is_empty() {
            String::new()
        } else {
            format!(" {}", sequence(uids).replace(',', " "))
        }
    )
}

#[tokio::test]
async fn gmail_dense_head_and_history_use_one_small_search_each() {
    let f = Fixture::new().await;
    let mut config = f.config(Security::Tls);
    config.kind = ProviderKind::Gmail;
    let provider = ImapProvider::new(config, credentials())
        .unwrap()
        .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
        .unwrap();
    let peer = tokio::spawn(async move {
        let mut wire = f.accept(false, false).await;
        imap_login(&mut wire, false).await;
        command(
            &mut wire,
            "CAPABILITY",
            "* CAPABILITY IMAP4rev1 X-GM-EXT-1\r\n$TAG OK done\r\n",
        )
        .await;
        let mut search_bytes = 0;
        for (lower, upper, newest) in [(9600, u32::MAX, 10_001), (9401, 9801, 9801)] {
            command(&mut wire, "EXAMINE \"INBOX\"", "* 10000 EXISTS\r\n* OK [UIDVALIDITY 17] valid\r\n* OK [UIDNEXT 10001] next\r\n$TAG OK selected\r\n").await;
            // A UID assigned between EXAMINE and SEARCH is included on the root.
            let candidates: Vec<_> = (lower..=newest).collect();
            let response = search_reply(&candidates);
            search_bytes += response.split_once("\r\n").unwrap().0.len() + 2;
            command(
                &mut wire,
                &format!("UID SEARCH ALL UID {lower}:{upper}"),
                &response,
            )
            .await;
            let uids: Vec<_> = (newest - 199..=newest).rev().take(200).collect();
            assert_eq!(uids.len(), 200);
            for chunk in uids.chunks(50) {
                command(
                    &mut wire,
                    &format!(
                        "UID FETCH {} (UID FLAGS X-GM-MSGID X-GM-LABELS)",
                        sequence(chunk)
                    ),
                    &format!("{}$TAG OK done\r\n", observations(chunk, false)),
                )
                .await;
            }
        }
        let prior_bytes: usize = [
            (1..=10001).collect::<Vec<_>>(),
            (8778..=9801).collect::<Vec<_>>(),
        ]
        .iter()
        .map(|uids| search_reply(uids).split_once("\r\n").unwrap().0.len() + 2)
        .sum();
        assert!(
            search_bytes * 10 < prior_bytes,
            "{search_bytes} vs {prior_bytes}"
        );
        (search_bytes, prior_bytes)
    });
    let cold = provider
        .reconcile("INBOX", None, 200, &Known, None)
        .await
        .unwrap();
    assert_eq!(cold.rows.len(), 200);
    let next = cold.next.as_ref().unwrap();
    assert_eq!((next.upper_uid, next.before_uid), (10_001, 9_802));
    let warm = provider
        .reconcile("INBOX", Some(next), 200, &Known, None)
        .await
        .unwrap();
    assert_eq!(warm.rows.len(), 200);
    assert_eq!(warm.next.as_ref().unwrap().before_uid, 9_602);
    assert!(!warm.full_coverage);
    drop(provider);
    let (after, before) = peer.await.unwrap();
    println!(
        "Gmail dense fixture: two searches; untagged search response bytes {before} -> {after}"
    );
}

#[tokio::test]
async fn gmail_sparse_history_only_finishes_after_reading_the_older_prefix() {
    let f = Fixture::new().await;
    let mut config = f.config(Security::Tls);
    config.kind = ProviderKind::Gmail;
    config.full_imap_exposure_confirmed = true;
    let provider = ImapProvider::new(config, credentials())
        .unwrap()
        .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
        .unwrap();
    let peer = tokio::spawn(async move {
        let mut wire = f.accept(false, false).await;
        imap_login(&mut wire, false).await;
        command(
            &mut wire,
            "CAPABILITY",
            "* CAPABILITY IMAP4rev1 CONDSTORE X-GM-EXT-1\r\n$TAG OK done\r\n",
        )
        .await;
        command(&mut wire, "EXAMINE \"INBOX\" (CONDSTORE)", "* 5 EXISTS\r\n* OK [UIDVALIDITY 17] valid\r\n* OK [UIDNEXT 10001] next\r\n* OK [HIGHESTMODSEQ 90] high\r\n$TAG OK selected\r\n").await;
        command(
            &mut wire,
            "UID SEARCH ALL UID 9737:9800",
            &search_reply(&[9800, 9800]),
        )
        .await;
        command(
            &mut wire,
            "UID SEARCH ALL UID 8777:9736",
            &search_reply(&[9000]),
        )
        .await;
        command(
            &mut wire,
            "UID SEARCH ALL UID 1:8776",
            &search_reply(&[2, 8776]),
        )
        .await;
        // The entire page has exact search evidence, except 9000 was expunged
        // before FETCH. The provider must not emit that row.
        let uids = [9800, 8776, 2];
        command(
            &mut wire,
            "UID FETCH 9800,9000,8776,2 (UID FLAGS X-GM-MSGID X-GM-LABELS)",
            &format!("{}$TAG OK done\r\n", observations(&uids, false)),
        )
        .await;
    });
    let token = PageToken {
        graph_next: None,
        account_id: "fixture-account".into(),
        folder: "INBOX".into(),
        uidvalidity: 17,
        upper_uid: 10_000,
        before_uid: 9801,
        query: Search::default(),
        modseq: Some(87),
    };
    let page = provider
        .reconcile("INBOX", Some(&token), 20, &Known, None)
        .await
        .unwrap();
    assert!(page.full_coverage);
    assert!(page.next.is_none());
    assert_eq!(page.checkpoint.unwrap().modseq, 87);
    assert_eq!(
        page.rows
            .iter()
            .map(|row| match row {
                MetadataChange::Mutable(row) => row.reference.uid,
                _ => panic!("expected mutable metadata"),
            })
            .collect::<Vec<_>>(),
        vec![9800, 8776, 2]
    );
    drop(provider);
    peer.await.unwrap();
}
