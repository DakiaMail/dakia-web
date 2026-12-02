//! Bounded transport of calendar MIME data already acquired for this message.
//! Parsing and review happen in the reader; no resource URLs are followed.
use dakia_domain::CalendarSource;
use mail_parser::MimeHeaders;
pub(crate) fn sources(raw: &[u8], parsed: &mail_parser::Message<'_>) -> Vec<CalendarSource> {
    let mut out = Vec::new();
    for part in parsed
        .parts
        .iter()
        .take(128)
        .filter(|part| {
            part.is_content_type("text", "calendar")
                || part
                    .attachment_name()
                    .is_some_and(|n| n.to_ascii_lowercase().ends_with(".ics"))
        })
        .take(5)
    {
        let source = if part.attachment_name().is_some()
            || part
                .content_disposition()
                .is_some_and(|d| d.is_attachment())
        {
            "Attached calendar"
        } else {
            "Inline calendar"
        };
        // Check encoded size before allocating a decoded buffer.
        let size = part.offset_end.saturating_sub(part.offset_body);
        if out.len() == 4 || size > 96 * 1024 {
            out.push(CalendarSource {
                source: "Calendar input limit exceeded; review the original message".into(),
                text: String::new(),
            });
            break;
        }
        match crate::mail::attachment_bytes(raw, part)
            .ok()
            .filter(|b| b.len() <= 64 * 1024)
            .and_then(|b| String::from_utf8(b).ok())
        {
            Some(text) => out.push(CalendarSource {
                source: source.into(),
                text,
            }),
            None => out.push(CalendarSource {
                source: "Calendar could not be decoded safely; review the original message".into(),
                text: String::new(),
            }),
        }
    }
    if parsed.parts.len() > 128 && out.len() < 5 {
        out.push(CalendarSource {
            source: "MIME part limit exceeded; review the original message".into(),
            text: String::new(),
        });
    }
    out
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inline_and_attachment_transfer_decoding_and_limits() {
        let raw = b"MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/calendar\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nBEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n--x\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=invite.ics\r\nContent-Transfer-Encoding: base64\r\n\r\nQkVHSU46VkNBTEVOREFSDQpWRVJTSU9OOjIuMA0KRU5EOlZDQUxFTkRBUg==\r\n--x--\r\n";
        let parsed = mail_parser::MessageParser::default().parse(raw).unwrap();
        let parts = sources(raw, &parsed);
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].text.trim(), parts[1].text.trim());
        assert_eq!(parts[0].source, "Inline calendar");
        assert_eq!(parts[1].source, "Attached calendar");
        let huge = format!("Content-Type: text/calendar\r\n\r\n{}", "x".repeat(100_000));
        let parsed = mail_parser::MessageParser::default()
            .parse(huge.as_bytes())
            .unwrap();
        assert!(sources(huge.as_bytes(), &parsed)[0].text.is_empty());
    }
}
