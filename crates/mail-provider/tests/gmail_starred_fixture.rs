mod common;
use common::{command, credentials, imap_login, Fixture};
use dakia_mail_provider::{imap::ImapProvider, ProviderKind, Security};

#[tokio::test]
async fn gmail_starred_fetches_headers_only_for_new_uids_and_never_ingests_a_raced_negative() {
    let f = Fixture::new().await;
    let mut config = f.config(Security::Tls);
    config.kind = ProviderKind::Gmail;
    let provider = ImapProvider::new(config, credentials())
        .unwrap()
        .with_root(native_tls::Certificate::from_der(&f.cert).unwrap())
        .unwrap();
    let folder = "[Gmail]/Tarniga";
    let peer = tokio::spawn(async move {
        let mut wire = f.accept(false, false).await;
        imap_login(&mut wire, false).await;
        for (epoch, positive, fetch) in [
            (17, "8", Some((8, true))),
            (17, "8", None),
            (17, "8 9", Some((9, true))),
            (18, "8", Some((8, false))),
            (18, "", None),
        ] {
            command(
                &mut wire,
                &format!("EXAMINE \"{folder}\""),
                &format!("* OK [UIDVALIDITY {epoch}] valid\r\n$TAG OK selected\r\n"),
            )
            .await;
            command(
                &mut wire,
                "UID SEARCH FLAGGED",
                &format!(
                    "* SEARCH{}\r\n$TAG OK searched\r\n",
                    if positive.is_empty() {
                        String::new()
                    } else {
                        format!(" {positive}")
                    }
                ),
            )
            .await;
            if let Some((uid, starred)) = fetch {
                let headers = "Subject: synthetic fixture\r\n\r\n";
                let flags = if starred { "\\Flagged" } else { "" };
                command(&mut wire,
                    &format!("UID FETCH {uid} (UID FLAGS RFC822.SIZE INTERNALDATE X-GM-MSGID X-GM-THRID X-GM-LABELS BODY.PEEK[HEADER]<0.65536>)"),
                    &format!("* 1 FETCH (UID {uid} FLAGS ({flags}) RFC822.SIZE 100 INTERNALDATE \"28-Oct-2026 20:30:00 +0200\" X-GM-MSGID {uid} X-GM-THRID 100 X-GM-LABELS (\"Label A\" \"Label B\") BODY[HEADER]<0> {{{}}}\r\n{headers})\r\n$TAG OK metadata\r\n", headers.len())).await;
            }
        }
        command(
            &mut wire,
            &format!("EXAMINE \"{folder}\""),
            "* OK [UIDVALIDITY 18] valid\r\n$TAG OK selected\r\n",
        )
        .await;
        let oversized = (1..=dakia_mail_provider::GMAIL_STARRED_UID_LIMIT + 1)
            .map(|uid| uid.to_string())
            .collect::<Vec<_>>()
            .join(" ");
        command(
            &mut wire,
            "UID SEARCH FLAGGED",
            &format!("* SEARCH {oversized}\r\n$TAG OK searched\r\n"),
        )
        .await;
    });
    let cold = provider
        .gmail_starred_page(folder, 0, &[])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(cold.uids, vec![8]);
    assert_eq!(cold.rows.len(), 1);
    let unchanged = provider
        .gmail_starred_page(folder, 17, &[8])
        .await
        .unwrap()
        .unwrap();
    assert!(unchanged.rows.is_empty());
    assert_eq!(unchanged.uids, vec![8]);
    let delta = provider
        .gmail_starred_page(folder, 17, &[8])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(delta.uids, vec![8, 9]);
    assert_eq!(delta.rows[0].reference.uid, 9);
    let reset = provider
        .gmail_starred_page(folder, 17, &[8, 9])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(reset.uidvalidity, 18);
    assert_eq!(reset.uids, vec![8]);
    assert!(reset.rows.is_empty());
    let empty = provider
        .gmail_starred_page(folder, 18, &[])
        .await
        .unwrap()
        .unwrap();
    assert!(empty.uids.is_empty() && empty.rows.is_empty());
    assert!(provider
        .gmail_starred_page(folder, 18, &[])
        .await
        .unwrap()
        .is_none());
    peer.await.unwrap();
}
