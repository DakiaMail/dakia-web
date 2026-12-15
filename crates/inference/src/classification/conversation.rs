use super::{has, EmailClassificationInput, RULES};

// Keep the full body available to receipt, calendar and attention detection.
// Only authorship evidence needs to stop at a signature or quoted message.
pub(super) fn original(plain: &str, fallback: &str) -> String {
    let source = if plain.trim().is_empty() {
        fallback
    } else {
        plain
    };
    let mut words = Vec::new();
    for line in source.lines() {
        let line = line.trim();
        let lower = line.to_lowercase();
        let marker = lower.trim_start_matches(['-', ' ']);
        if matches!(
            lower.as_str(),
            "--" | "best regards," | "kind regards," | "regards," | "lugupidamisega"
        ) || marker.starts_with("forwarded message")
            || marker.starts_with("begin forwarded message")
            || marker.starts_with("original message")
            || lower.starts_with("sent from my ")
            || (lower.starts_with("on ") && lower.ends_with("wrote:"))
            || (lower.starts_with("from:") && lower.contains('@'))
        {
            break;
        }
        if !line.starts_with('>') {
            words.extend(
                line.split_whitespace()
                    .filter(|w| !w.contains("://") && !w.starts_with("www.")),
            );
        }
    }
    words.join(" ").to_lowercase()
}

pub(super) fn delivery_test(subject: &str, prose: &str) -> bool {
    subject.contains("test")
        && has(prose, &["this is a test", "test message", "test email"])
        && has(
            prose,
            &["delivery", "deliverability", "smtp", "mail routing"],
        )
}

pub(super) fn outreach(input: &EmailClassificationInput, prose: &str) -> bool {
    // Mail to a forwarded alias can have a different To address. Require
    // first-person intent at the beginning, not a quoted call to action.
    (input.direct_recipient || input.recipient_count == 1)
        && input.from_address.contains('@')
        && prose.split_whitespace().count() >= 5
        && RULES.phrases["first_person_request"]
            .iter()
            .any(|p| prose.starts_with(p))
}

pub(super) fn authored(input: &EmailClassificationInput, prose: &str) -> bool {
    if !input.from_address.contains('@') {
        return false;
    }
    let count = prose.split_whitespace().count();
    let greeting = RULES.phrases["personal_greeting"]
        .iter()
        .any(|g| prose.starts_with(g));
    let question = prose.contains('?') && count >= 4;
    let request = RULES.has("personal_request", prose);
    let introduction = RULES.has("personal_introduction", prose);
    if input.group_recipient {
        return greeting
            && count >= 8
            && (question || introduction)
            && (request || RULES.has("group_coordination", prose));
    }
    if !input.direct_recipient {
        return false;
    }
    // A generic greeting and a rhetorical question are common in broadcasts.
    (request && (question || greeting || input.known_correspondence))
        || (greeting && introduction && count >= 5)
        || (input.known_correspondence && (question || (greeting && count >= 5)))
}

pub(super) fn relay(input: &EmailClassificationInput, subject: &str, prose: &str) -> bool {
    let Some((_, domain)) = input.from_address.trim().rsplit_once('@') else {
        return false;
    };
    match domain.to_ascii_lowercase().as_str() {
        "okidoki.ee" if subject.starts_with("sõnum kasutajalt") => {
            let Some((note, _)) = prose
                .strip_prefix("uus sõnum ")
                .and_then(|s| s.split_once(" kasutaja "))
            else {
                return false;
            };
            note.split_whitespace().count() >= 5
                && (note.starts_with("tere")
                    || note.contains('?')
                    || RULES.has("personal_request", note))
        }
        "user.luma-mail.com" => {
            let Some((before, _)) = prose.split_once("view event:") else {
                return false;
            };
            let Some(author) = input
                .from_name
                .as_ref()
                .map(|name| name.trim().to_lowercase())
                .filter(|s| !s.is_empty())
            else {
                return false;
            };
            let Some((_, note)) = before.rsplit_once(&author) else {
                return false;
            };
            let note = note.trim();
            note.split_whitespace().count() >= 4
                && !note.contains("how did you like")
                && has(
                    note,
                    &[
                        "when you arrive",
                        "meet us ",
                        "please come",
                        "we'll meet",
                        "see you ",
                        "please bring",
                        "location has changed",
                    ],
                )
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::super::{detect, tests::mail};
    use dakia_domain::InboxKind;

    #[test]
    fn greetings_need_original_intent() {
        for text in [
            "Hello, have you seen our new features?",
            "Tere! Kas kõik kontaktandmed on õiged?",
            "Hello, more information https://example.test/?q=can&x=1",
            "Hi Sam,\n-- \nCould you reserve a room?",
            "Hello,\n---------- Forwarded message ---------\nCan we meet on Friday?",
            "Hello,\n> Could we review the release?",
        ] {
            let mut m = mail("Update", text);
            m.direct_recipient = true;
            assert_eq!(detect(&m).conversation_at, None, "{text}");
        }
        let mut m = mail("Mail test", "This is a test of outbound delivery.");
        m.direct_recipient = true;
        m.known_correspondence = true;
        assert_eq!(detect(&m).kind, InboxKind::Automated);
    }

    #[test]
    fn admits_introductions_group_plans_and_forwarded_alias_requests() {
        let mut m = mail("Meeting", "Hello, I'd like to schedule a call on Friday.");
        m.direct_recipient = true;
        assert!(detect(&m).conversation_at.is_some());
        m.direct_recipient = false;
        m.group_recipient = true;
        assert!(detect(&m).conversation_at.is_none());
        m.body_text = "Hi everyone, please bring a snack. Who can bring cups?".into();
        assert!(detect(&m).conversation_at.is_some());
        m.classification_signals = "Mailing-list identifier header present".into();
        assert!(detect(&m).conversation_at.is_none());

        let mut m = mail("Registration", "I would like to join your art class.");
        m.recipient_count = 1;
        m.classification_signals = "Bulk delivery service header present".into();
        assert!(detect(&m).conversation_at.is_some());
        m.from_address = "no-reply@example.test".into();
        assert!(detect(&m).conversation_at.is_none());
    }

    #[test]
    fn only_structured_notes_bypass_wrapper_noise() {
        let mut m = mail(
            "Workshop",
            "Workshop Alex Please bring a notebook tomorrow View Event: link",
        );
        m.from_address = "events@user.luma-mail.com".into();
        m.direct_recipient = true;
        m.classification_signals = "Mailing-list unsubscribe header present".into();
        assert!(detect(&m).conversation_at.is_some());
        m.body_text = "Workshop Alex How did you like the event? View Event: link".into();
        assert!(detect(&m).conversation_at.is_none());
        m.body_text = "Uus sõnum Tere, kas sobib homme kell kolm? Kasutaja Alex".into();
        m.from_address = "alerts@okidoki.ee".into();
        m.subject = "Sõnum kasutajalt".into();
        m.repeated_template = true;
        assert!(detect(&m).conversation_at.is_some());
        m.from_address.push_str(".example.test");
        assert!(detect(&m).conversation_at.is_none());
    }
}
