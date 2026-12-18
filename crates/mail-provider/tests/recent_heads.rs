mod common;
use common::*;
use dakia_mail_provider::*;

#[tokio::test]
async fn recent_head_caps_bootstrap_and_resumes_incremental_in_order() {
    let f = Fixture::new().await;
    let client = AccountProvider::new(f.config(Security::Tls), credentials())
        .unwrap()
        .with_imap_root(native_tls::Certificate::from_der(&f.cert).unwrap())
        .unwrap();
    let server = tokio::spawn(async move {
        let mut w = f.accept(false, false).await;
        imap_login(&mut w, false).await;
        for (query, result, uid, epoch) in [
            ("1:1", "42", 42, 17),
            ("UID 43:*", "49 54", 49, 17),
            ("UID 50:*", "54", 54, 17),
            ("3:3", "11", 11, 21),
        ] {
            let count = if uid == 42 { 1 } else { 3 };
            command(
                &mut w,
                "EXAMINE \"INBOX\"",
                &format!(
                    "* {count} EXISTS\r\n* OK [UIDVALIDITY {epoch}] valid\r\n$TAG OK selected\r\n"
                ),
            )
            .await;
            command(
                &mut w,
                &format!("UID SEARCH {query}"),
                &format!("* SEARCH {result}\r\n$TAG OK result\r\n"),
            )
            .await;
            let fetch = line(&mut w).await;
            let (tag, cmd) = fetch.trim_end().split_once(' ').unwrap();
            assert!(
                cmd.starts_with(&format!("UID FETCH {uid} ")) && cmd.contains("BODY.PEEK[HEADER]")
            );
            let h = "From: fixture@example.invalid\r\nSubject: test\r\n\r\n";
            reply(&mut w,&format!("* 1 FETCH (UID {uid} FLAGS () RFC822.SIZE 70000 INTERNALDATE \"29-Oct-2026 00:00:00 +0000\" BODY[HEADER]<0> {{{}}}\r\n{h})\r\n{tag} OK result\r\n",h.len())).await;
        }
    });
    let mut checkpoint = None;
    for uid in [42, 49, 54, 11] {
        let page = client
            .recent_head("INBOX", checkpoint.as_ref(), 1)
            .await
            .unwrap();
        assert_eq!(page.rows.len(), 1);
        assert_eq!(page.checkpoint.uid, uid);
        checkpoint = Some(page.checkpoint);
    }
    server.await.unwrap();
}

#[tokio::test]
async fn old_flag_recheck_is_exact_and_epoch_safe() {
    let f = Fixture::new().await;
    let client = AccountProvider::new(f.config(Security::Tls), credentials())
        .unwrap()
        .with_imap_root(native_tls::Certificate::from_der(&f.cert).unwrap())
        .unwrap();
    let r = MessageRef {
        graph_id: None,
        account_id: client.account_id().to_string(),
        folder: "Archive".into(),
        uidvalidity: 17,
        uid: 42,
    };
    let server = tokio::spawn(async move {
        let mut w = f.accept(false, false).await;
        imap_login(&mut w, false).await;
        for (epoch, flags) in [(17, "\\Flagged"), (17, ""), (18, "")] {
            command(
                &mut w,
                "EXAMINE \"Archive\"",
                &format!(
                    "* 10000 EXISTS\r\n* OK [UIDVALIDITY {epoch}] valid\r\n$TAG OK selected\r\n"
                ),
            )
            .await;
            if epoch != 17 {
                break;
            }
            let fetch = line(&mut w).await;
            let (tag, cmd) = fetch.trim_end().split_once(' ').unwrap();
            assert!(cmd.starts_with("UID FETCH 42 ") && cmd.contains("BODY.PEEK[HEADER]"));
            let h = "From: fixture@example.invalid\r\nSubject: old\r\n\r\n";
            reply(&mut w,&format!("* 1 FETCH (UID 42 FLAGS ({flags}) RFC822.SIZE 70000 INTERNALDATE \"29-Oct-2001 00:00:00 +0000\" BODY[HEADER]<0> {{{}}}\r\n{h})\r\n{tag} OK result\r\n",h.len())).await;
        }
    });
    assert!(client.current_flags(&r).await.unwrap().unwrap().starred);
    assert!(!client.current_flags(&r).await.unwrap().unwrap().starred);
    assert!(client.current_flags(&r).await.unwrap().is_none());
    server.await.unwrap();
}
