//! Synthetic provider → MIME/cache → authenticated reader API contract.
use super::*;
#[tokio::test]
async fn calendar_parts_reach_only_the_owned_reader_and_legacy_raw_is_reused() {
    use axum::{
        body::{to_bytes, Body},
        http::Request,
    };
    use sha2::{Digest, Sha256};
    use tower::ServiceExt;
    let (_dir, app, user, a, provider) = controlled().await;
    let rows = app
        .mail
        .snapshot_page(&app.store, &a, "INBOX", None)
        .await
        .unwrap();
    let id = rows.rows[0].id.clone();
    let invite = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:synthetic@example.invalid\r\nSEQUENCE:0\r\nDTSTART:20261204T100000Z\r\nDTEND:20261204T103000Z\r\nSUMMARY:Fixture interview\r\nEND:VEVENT\r\nEND:VCALENDAR";
    let raw = format!("From: sender@example.invalid\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=fixture\r\n\r\n--fixture\r\nContent-Type: text/plain\r\n\r\nFixture body remains readable.\r\n--fixture\r\nContent-Type: text/calendar\r\nContent-Disposition: attachment\r\n\r\n{invite}\r\n--fixture\r\nContent-Type: application/ics\r\nContent-Disposition: attachment; filename=invite.ics\r\n\r\n{invite}\r\n--fixture--\r\n");
    *provider.raw.lock().await = raw.as_bytes().to_vec();
    let content = app.mail.content(&app.store, &a, &id).await.unwrap();
    assert!(content.text.contains("Fixture body remains readable"));
    assert_eq!(content.calendar_sources.as_ref().unwrap().len(), 2);
    let named = content
        .attachments
        .iter()
        .find(|p| p.filename == "invite.ics")
        .unwrap();
    let original = app
        .mail
        .received_attachment(&app.store, &a, &named.id)
        .await
        .unwrap();
    assert_eq!(String::from_utf8(original).unwrap().trim(), invite);
    let fetches = provider.foreground_fetch_calls.load(Ordering::SeqCst);
    // Simulate a reader cache written before this feature, retaining its raw MIME.
    let mut legacy = content.clone();
    legacy.calendar_sources = None;
    app.store
        .cache_content_with_raw(&a, &legacy, Some(raw.as_bytes()), 1024 * 1024)
        .await
        .unwrap();
    sqlx::query("INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES(?,?,?,?)")
        .bind(URL_SAFE_NO_PAD.encode(Sha256::digest(b"calendar-fixture")))
        .bind(&user)
        .bind("fixture")
        .bind(4102444800_i64)
        .execute(app.store.sqlite_control_for_test())
        .await
        .unwrap();
    let request = |account: &str| {
        Request::builder()
            .uri(format!("/api/accounts/{account}/messages/{id}"))
            .header("cookie", "__Host-dakia=calendar-fixture")
            .body(Body::empty())
            .unwrap()
    };
    let response = crate::router(app.clone())
        .oneshot(request(a.id()))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let decoded: MessageContent =
        serde_json::from_slice(&to_bytes(response.into_body(), 256 * 1024).await.unwrap()).unwrap();
    assert_eq!(decoded.calendar_sources, content.calendar_sources);
    assert_eq!(decoded.attachments, content.attachments);
    assert_eq!(
        provider.foreground_fetch_calls.load(Ordering::SeqCst),
        fetches
    );
    assert!(provider.mutations.lock().await.is_empty());
    assert_ne!(
        crate::router(app)
            .oneshot(request("not-owned"))
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
}
