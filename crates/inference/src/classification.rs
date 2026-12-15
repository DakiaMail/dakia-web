//! Bounded deterministic mail detection. No models, network calls, or account state.
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use dakia_domain::*;
use regex::Regex;
use scraper::{Html, Selector};
use serde_json::Value;
use std::sync::LazyLock;
use url::Url;

use crate::rules::{policy_revision, RULES};
mod conversation;
const MAX_TEXT: usize = 16_000;
#[derive(Debug, Clone)]
pub struct EmailClassificationInput {
    pub from_name: Option<String>,
    pub from_address: String,
    pub subject: String,
    pub body_text: String,
    pub classification_signals: String,
    pub known_correspondence: bool,
    pub direct_recipient: bool,
    pub recipient_count: usize,
    pub group_recipient: bool,
    pub repeated_template: bool,
    pub received_at: String,
    pub html: String,
    pub calendar: String,
}
impl EmailClassificationInput {
    pub fn new(
        name: Option<&str>,
        address: &str,
        subject: &str,
        body: &str,
        signals: &str,
    ) -> Self {
        Self {
            from_name: name.map(str::to_owned),
            from_address: address.into(),
            subject: subject.chars().take(1000).collect(),
            body_text: body.chars().take(MAX_TEXT).collect(),
            classification_signals: signals.into(),
            known_correspondence: false,
            direct_recipient: false,
            recipient_count: 0,
            group_recipient: false,
            repeated_template: false,
            received_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
            html: String::new(),
            calendar: String::new(),
        }
    }
    pub fn with_known_correspondence(mut self, known: bool) -> Self {
        self.known_correspondence = known;
        self
    }
}
#[derive(Default)]
pub struct LocalEmailClassifier;
impl LocalEmailClassifier {
    pub fn revision(&self) -> &str {
        policy_revision()
    }
    pub fn classify(
        &mut self,
        inputs: &[EmailClassificationInput],
    ) -> anyhow::Result<Vec<Classification>> {
        Ok(inputs.iter().map(detect).collect())
    }
}
fn has(text: &str, phrases: &[&str]) -> bool {
    phrases.iter().any(|p| text.contains(p))
}
fn current_text(text: &str) -> String {
    text.lines()
        .take_while(|line| {
            let l = line.trim().to_lowercase();
            !(l.starts_with("-----original message")
                || l.starts_with("on ") && l.ends_with("wrote:"))
        })
        .filter(|line| !line.trim_start().starts_with('>'))
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_TEXT)
        .collect()
}
fn hidden_or_quoted(element: &scraper::node::Element) -> bool {
    matches!(
        element.name(),
        "script" | "style" | "blockquote" | "head" | "template"
    ) || element.attr("hidden").is_some()
        || element
            .attr("class")
            .is_some_and(|c| has(c, &["gmail_quote", "yahoo_quoted"]))
        || element.attr("id") == Some("divRplyFwdMsg")
}
fn visible_html(doc: &Html) -> String {
    doc.tree
        .root()
        .descendants()
        .filter_map(|node| {
            let scraper::Node::Text(text) = node.value() else {
                return None;
            };
            let quoted = node
                .ancestors()
                .any(|a| a.value().as_element().is_some_and(hidden_or_quoted));
            (!quoted).then_some(text.as_ref())
        })
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_TEXT)
        .collect()
}
fn regex(pattern: &Regex, text: &str) -> Option<String> {
    pattern
        .captures(text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim().into())
}
fn detail(
    out: &mut Classification,
    kind: DetectedType,
    label: &str,
    value: String,
    action: Option<DetailAction>,
) {
    if !value.is_empty()
        && value.len() <= 2048
        && !value.chars().any(char::is_control)
        && out.details.len() < 16
    {
        out.details.push(MailDetail {
            email_type: kind,
            label: label.into(),
            value,
            action,
        });
    }
}
fn attention(out: &mut Classification, label: &str, expires_at: Option<String>) {
    if !out.attention.iter().any(|a| a.label == label) {
        out.attention.push(AttentionReason {
            label: label.into(),
            expires_at,
        });
    }
}
fn add(out: &mut Classification, kind: DetectedType) {
    if !out.types.contains(&kind) {
        out.types.push(kind);
    }
}
pub fn safe_link(value: &str) -> bool {
    let Ok(url) = Url::parse(value) else {
        return false;
    };
    let host = url
        .host_str()
        .unwrap_or_default()
        .trim_end_matches('.')
        .to_lowercase();
    matches!(url.scheme(), "https" | "http")
        && url.username().is_empty()
        && url.password().is_none()
        && !host.is_empty()
        && host != "localhost"
        && !host.ends_with(".localhost")
        && !host.ends_with(".local")
        && host.parse::<std::net::IpAddr>().is_err()
        && !host.starts_with('[')
        && !value.chars().any(char::is_control)
}
fn structured(value: &Value, out: &mut Classification, depth: usize) {
    if depth > 8 {
        return;
    }
    if let Some(items) = value.as_array() {
        for v in items.iter().take(30) {
            structured(v, out, depth + 1);
        }
        return;
    }
    let Some(obj) = value.as_object() else { return };
    let kind = obj
        .get("@type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("");
    let t = match kind {
        "Order" => Some(DetectedType::Order),
        "Invoice" => Some(DetectedType::Invoice),
        "ParcelDelivery" => Some(DetectedType::Shipping),
        "FlightReservation" | "Flight" => Some(DetectedType::FlightBooking),
        "EventReservation" | "Event" => Some(DetectedType::EventInvitation),
        _ => None,
    };
    if let Some(t) = t {
        add(out, t.clone());
        if kind == "ParcelDelivery" {
            if let Some(link) = obj
                .get("trackingUrl")
                .and_then(Value::as_str)
                .filter(|s| s.starts_with("https://") && safe_link(s))
            {
                detail(
                    out,
                    t.clone(),
                    "Track shipment",
                    link.into(),
                    Some(DetailAction::Open),
                );
            }
        } else {
            for (key, label, copy) in [
                ("orderNumber", "Order", true),
                ("confirmationNumber", "Reference", true),
                ("reservationNumber", "Reference", true),
                ("flightNumber", "Flight", false),
                ("startDate", "Starts", false),
                ("departureTime", "Departs", false),
            ] {
                if let Some(value) = obj.get(key).and_then(Value::as_str) {
                    detail(
                        out,
                        t.clone(),
                        label,
                        value.into(),
                        copy.then_some(DetailAction::Copy),
                    );
                }
            }
        }
        if obj
            .get("reservationStatus")
            .and_then(Value::as_str)
            .is_some_and(|s| s.ends_with("ReservationCancelled"))
        {
            attention(out, "Booking cancelled", None);
        }
        if let Some(v) = obj.get("reservationFor") {
            structured(v, out, depth + 1);
        }
    }
    if let Some(v) = obj.get("@graph") {
        structured(v, out, depth + 1);
    }
}
fn calendar(input: &str, out: &mut Classification) {
    let unfolded = input.replace("\r\n ", "").replace("\r\n\t", "");
    if !unfolded.lines().any(|l| l.trim() == "BEGIN:VEVENT") {
        return;
    }
    add(out, DetectedType::EventInvitation);
    for line in unfolded.lines().take(200) {
        if let Some(value) = line.strip_prefix("SUMMARY:") {
            detail(
                out,
                DetectedType::EventInvitation,
                "Event",
                value.trim().into(),
                None,
            );
        }
        if let Some(value) = line.strip_prefix("DTSTART:") {
            if let Ok(time) = chrono::NaiveDateTime::parse_from_str(value.trim(), "%Y%m%dT%H%M%SZ")
            {
                detail(
                    out,
                    DetectedType::EventInvitation,
                    "Starts",
                    time.and_utc().to_rfc3339_opts(SecondsFormat::Millis, true),
                    None,
                );
            }
        }
        if line.trim() == "METHOD:CANCEL" || line.trim() == "STATUS:CANCELLED" {
            attention(out, "Event cancelled", None);
        }
    }
}
pub fn detect(input: &EmailClassificationInput) -> Classification {
    let mut out = Classification {
        status: CategoryStatus::Ready,
        policy_revision: policy_revision().into(),
        ..Default::default()
    };
    let html: String = input.html.chars().take(256_000).collect();
    let doc = Html::parse_document(&html);
    let body = if input.body_text.trim().is_empty() {
        visible_html(&doc)
    } else {
        current_text(&input.body_text)
    };
    let own = format!("{} {}", input.subject, body);
    let text = own.to_lowercase();
    let signals: Vec<_> = input
        .classification_signals
        .lines()
        .map(|s| s.trim().to_ascii_lowercase())
        .collect();
    let list = signals.iter().any(|s| {
        matches!(
            s.as_str(),
            "mailing-list identifier header present"
                | "mailing-list precedence header"
                | "bulk-mail precedence header"
        ) || s == "gmail category: promotions"
    });
    let footer_unsubscribe = doc
        .select(&Selector::parse("a[href]").unwrap())
        .take(200)
        .filter(|a| {
            a.value().attr("hidden").is_none()
                && !a.ancestors().any(|node| {
                    node.value().as_element().is_some_and(|e| {
                        matches!(e.name(), "blockquote" | "head" | "template")
                            || e.attr("hidden").is_some()
                            || e.attr("class")
                                .is_some_and(|c| has(c, &["gmail_quote", "yahoo_quoted"]))
                            || e.attr("id").is_some_and(|id| id == "divRplyFwdMsg")
                    })
                })
        })
        .any(|a| {
            a.value().attr("rel").is_some_and(|rel| {
                rel.split_whitespace()
                    .any(|v| v.eq_ignore_ascii_case("unsubscribe"))
            }) || a.value().attr("href").is_some_and(|href| {
                Url::parse(href).is_ok_and(|url| {
                    matches!(url.scheme(), "http" | "https")
                        && RULES
                            .pattern("unsubscribe_path")
                            .is_match(&url.path().to_ascii_lowercase())
                })
            })
        });
    let unsubscribe = signals
        .iter()
        .any(|s| s == "mailing-list unsubscribe header present")
        || footer_unsubscribe;
    let generated = signals.iter().any(|s| {
        matches!(
            s.as_str(),
            "automatically generated message header" | "automatically replied message header"
        )
    });
    for rule in &RULES.type_phrases {
        if rule.any.iter().any(|phrase| text.contains(phrase)) {
            add(&mut out, rule.email_type.clone());
        }
    }
    let subject = input.subject.to_lowercase();
    let reply_context = signals.iter().any(|s| s == "reply thread header present")
        || RULES.pattern("reply_subject").is_match(&subject);
    let receipt_subject = RULES.pattern("receipt_subject").is_match(&input.subject);
    if receipt_subject {
        add(&mut out, DetectedType::Receipt);
    }
    let service_notice = RULES.has("service_notice", &subject)
        || RULES.phrases["export_archive"]
            .iter()
            .all(|phrase| subject.contains(phrase));
    if RULES.has("job_offer", &subject) {
        add(&mut out, DetectedType::Offer);
    }
    let delivery_service = signals
        .iter()
        .any(|s| s == "bulk delivery service header present");
    let role_sender = RULES
        .pattern("delivery_role_sender")
        .is_match(input.from_address.split('@').next().unwrap_or(""));
    let delivered_notice = role_sender && delivery_service;
    // Require two message-specific clues for reports/digests, including reports
    // sent from the recipient's own address. Neither sender name nor history
    // identifies whether the current message was generated.
    let generated_notice = RULES.has("automated_notice_subject", &subject)
        && RULES.has("automated_notice_body", &body.to_lowercase());
    let generated_document = signals
        .iter()
        .any(|s| s == "document generation application header present")
        && signals
            .iter()
            .any(|s| s == "pdf document attachment present");
    if list || (unsubscribe && !(input.known_correspondence && reply_context)) {
        add(&mut out, DetectedType::Newsletter);
    }
    static SCRIPT: LazyLock<Selector> =
        LazyLock::new(|| Selector::parse("script[type='application/ld+json']").unwrap());
    for script in doc.select(&SCRIPT).take(8) {
        if let Ok(value) = serde_json::from_str::<Value>(&script.inner_html()) {
            let context = value.get("@context").and_then(Value::as_str).unwrap_or("");
            if matches!(
                context,
                "http://schema.org" | "https://schema.org" | "https://schema.org/"
            ) {
                structured(&value, &mut out, 0);
            }
        }
    }
    calendar(&input.calendar, &mut out);
    let payment_failure = RULES.has("payment_failure", &text);
    let machine_transaction = out.types.iter().any(|t| {
        matches!(
            t,
            DetectedType::Receipt
                | DetectedType::Order
                | DetectedType::Shipping
                | DetectedType::VerificationCode
                | DetectedType::FlightBooking
        )
    }) || payment_failure;
    // Ambiguous replies remain visible; sender history alone never protects a notice.
    let direct_reply = reply_context && !generated && !list && !delivered_notice;
    let personal_invitation = input.known_correspondence
        && !generated
        && out.types.contains(&DetectedType::EventInvitation)
        && !machine_transaction
        && !list
        && !unsubscribe
        && !out.types.contains(&DetectedType::Offer);
    if !direct_reply
        && !personal_invitation
        && (generated
            || list
            || unsubscribe
            || out
                .types
                .iter()
                .any(|t| !matches!(t, DetectedType::EventInvitation | DetectedType::Invoice))
            || payment_failure
            || receipt_subject
            || service_notice
            || delivered_notice
            || generated_document
            || generated_notice
            || (delivery_service
                && signals
                    .iter()
                    .any(|s| s == "pdf document attachment present")
                && out.types.contains(&DetectedType::Invoice))
            || (out.types.contains(&DetectedType::Invoice)
                && RULES.has("invoice_subject", &subject)))
    {
        out.kind = InboxKind::Automated;
    }
    // Conversation admission is positive evidence, independent of extracted types.
    // Unknown messages remain available in All without a conversation timestamp.
    let local = input.from_address.trim().split('@').next().unwrap_or("");
    let prose = conversation::original(&input.body_text, &body);
    let test = conversation::delivery_test(&subject, &prose);
    let machine = test
        || RULES.pattern("machine_sender").is_match(local)
        || generated
        || list
        || (unsubscribe && !direct_reply)
        || delivered_notice
        || (generated_document && !direct_reply)
        || generated_notice
        || input.repeated_template
        || RULES.has("automatic_acknowledgement", &subject)
        || (signals.iter().any(|s| {
            matches!(
                s.as_str(),
                "gmail category: updates" | "gmail category: social" | "gmail category: forums"
            )
        }) && (delivery_service || service_notice || machine_transaction));
    if machine {
        out.kind = InboxKind::Automated;
    }
    let human = conversation::authored(input, &prose);
    // A verified wrapper may be generated even though the enclosed text
    // is an original message. Do not treat other mail from it as human.
    let relay = input.direct_recipient
        && !generated
        && !machine_transaction
        && !test
        && !service_notice
        && conversation::relay(input, &subject, &prose);
    if relay {
        out.kind = InboxKind::Personal;
    }
    let outreach = conversation::outreach(input, &prose);
    if relay
        || ((human || outreach)
            && !machine
            && (!delivery_service || outreach)
            && !service_notice
            && !payment_failure
            && !receipt_subject
            && !machine_transaction
            && !signals
                .iter()
                .any(|s| s.starts_with("gmail category: ") && s != "gmail category: personal")
            && out.kind == InboxKind::Personal)
    {
        out.conversation_at = Some(input.received_at.clone());
    }
    if out.types.contains(&DetectedType::FlightBooking) {
        if let Some(number) = regex(RULES.pattern("flight_number"), &own) {
            detail(
                &mut out,
                DetectedType::FlightBooking,
                "Flight",
                number,
                None,
            );
        }
        if let Some(route) = regex(RULES.pattern("flight_route"), &own) {
            detail(
                &mut out,
                DetectedType::FlightBooking,
                "Route",
                route.to_uppercase(),
                None,
            );
        }
    }
    if out.types.contains(&DetectedType::EventInvitation) {
        if let Some(title) =
            regex(RULES.pattern("event_title"), &input.subject).filter(|s| !s.trim().is_empty())
        {
            detail(
                &mut out,
                DetectedType::EventInvitation,
                "Event",
                title.trim().into(),
                None,
            );
        }
    }
    if out.types.contains(&DetectedType::VerificationCode) {
        // Require one contextual candidate; dates and unrelated bare numbers are not codes.
        let re = RULES.pattern("verification_code");
        let mut candidates: Vec<_> = re
            .captures_iter(&own)
            .filter_map(|c| c.get(1))
            .map(|c| c.as_str())
            .filter(|s| s.chars().any(|c| c.is_ascii_digit()))
            .collect();
        candidates.sort_unstable();
        candidates.dedup();
        if candidates.len() == 1 {
            detail(
                &mut out,
                DetectedType::VerificationCode,
                "Code",
                candidates[0].into(),
                Some(DetailAction::Copy),
            );
            if let Ok(received) = DateTime::parse_from_rfc3339(&input.received_at) {
                let validity = RULES.pattern("code_validity");
                let seconds = validity
                    .captures(&own)
                    .and_then(|c| {
                        let n = c.get(1)?.as_str().parse::<i64>().ok()?;
                        let unit = c.get(2)?.as_str().to_lowercase();
                        Some(
                            n * if unit.starts_with("hour") {
                                3600
                            } else if unit.starts_with("minute") {
                                60
                            } else {
                                1
                            },
                        )
                    })
                    .filter(|n| *n > 0 && *n <= 86400)
                    .unwrap_or(900);
                attention(
                    &mut out,
                    "Verification code",
                    Some(
                        (received + Duration::seconds(seconds))
                            .to_rfc3339_opts(SecondsFormat::Millis, true),
                    ),
                );
            }
        }
    }
    if payment_failure {
        attention(&mut out, "Payment failed", None);
    }
    if out.types.contains(&DetectedType::FlightBooking) && RULES.has("flight_changed", &text) {
        attention(&mut out, "Flight changed", None);
    }
    if out.types.contains(&DetectedType::EventInvitation) && RULES.has("event_changed", &text) {
        attention(&mut out, "Event changed", None);
    }
    if out.types.contains(&DetectedType::SecurityAlert) {
        attention(&mut out, "Account security", None);
    }
    for (t, key) in [
        (DetectedType::FlightBooking, "booking_reference"),
        (DetectedType::Order, "order_reference"),
    ] {
        if out.types.contains(&t) {
            if let Some(reference) = regex(RULES.pattern(key), &own) {
                detail(
                    &mut out,
                    t,
                    "Reference",
                    reference,
                    Some(DetailAction::Copy),
                );
            }
        }
    }
    if out.types.iter().any(|t| {
        matches!(
            t,
            DetectedType::Receipt | DetectedType::Invoice | DetectedType::Order
        )
    }) {
        if let Some(amount) = regex(RULES.pattern("amount"), &own)
            .map(|value| value.trim_end_matches(['.', ',']).trim().to_owned())
            .filter(|value| RULES.pattern("valid_amount").is_match(value))
        {
            let t = if out.types.contains(&DetectedType::Receipt) {
                DetectedType::Receipt
            } else if out.types.contains(&DetectedType::Invoice) {
                DetectedType::Invoice
            } else {
                DetectedType::Order
            };
            detail(&mut out, t, "Total", amount, None);
        }
    }
    if out.types.contains(&DetectedType::FlightBooking) {
        if let Some(phrase) = RULES.phrases["flight_status"]
            .iter()
            .find(|phrase| text.contains(phrase.as_str()))
        {
            detail(
                &mut out,
                DetectedType::FlightBooking,
                "Status",
                phrase.clone(),
                None,
            );
        }
    }
    static ANCHOR: LazyLock<Selector> = LazyLock::new(|| Selector::parse("a[href]").unwrap());
    for a in doc.select(&ANCHOR).take(100) {
        let label = a
            .text()
            .flat_map(str::split_whitespace)
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        let link = a.value().attr("href").unwrap_or("");
        if !safe_link(link) {
            continue;
        }
        if out.types.contains(&DetectedType::Shipping)
            && link.starts_with("https://")
            && RULES.phrases["track_shipment"].contains(&label)
            && !hidden_or_quoted(a.value())
            && !a
                .ancestors()
                .any(|node| node.value().as_element().is_some_and(hidden_or_quoted))
            && !out
                .details
                .iter()
                .any(|detail| detail.email_type == DetectedType::Shipping)
        {
            detail(
                &mut out,
                DetectedType::Shipping,
                "Track shipment",
                link.into(),
                Some(DetailAction::Open),
            );
        }
        if out.types.contains(&DetectedType::FlightBooking) && RULES.has("manage_booking", &label) {
            detail(
                &mut out,
                DetectedType::FlightBooking,
                "Manage booking",
                link.into(),
                Some(DetailAction::Open),
            );
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn mail(subject: &str, body: &str) -> EmailClassificationInput {
        EmailClassificationInput::new(Some("Alex"), "alex@example.test", subject, body, "")
    }
    #[test]
    fn unfamiliar_correspondence_is_personal() {
        for subject in [
            "Friday planning",
            "Hallo, wie geht es dir?",
            "Re: a quick question",
        ] {
            assert_eq!(
                detect(&mail(subject, "Could we talk tomorrow?")).kind,
                InboxKind::Personal
            );
        }
        assert_eq!(
            detect(&EmailClassificationInput::new(
                Some("Service"),
                "support@service.test",
                "A note",
                "Hello",
                ""
            ))
            .kind,
            InboxKind::Personal
        );
    }
    #[test]
    fn overlapping_types_and_context_are_independent() {
        let mut m = mail(
            "Your order confirmation and payment receipt",
            "Your shipment has shipped. Total: EUR 42.00",
        );
        m.known_correspondence = true;
        let c = detect(&m);
        assert_eq!(c.kind, InboxKind::Automated);
        for t in [
            DetectedType::Order,
            DetectedType::Receipt,
            DetectedType::Shipping,
        ] {
            assert!(c.types.contains(&t));
        }
        assert!(c.details.iter().any(|d| d.value == "EUR 42.00"));
        let c = detect(
            &mail("Invitation: lunch", "You have been invited").with_known_correspondence(true),
        );
        assert_eq!(c.kind, InboxKind::Personal);
        assert!(c.types.contains(&DetectedType::EventInvitation));
    }
    #[test]
    fn shipping_details_require_an_explicit_tracking_link() {
        let mut m = mail(
            "Your order confirmation",
            "Order number ABCD-1234. Your shipment is out for delivery. Tracking number TRACK123.",
        );
        m.html =
            r#"<blockquote><a href="https://carrier.example/old">Track shipment</a></blockquote>
            <a hidden href="https://carrier.example/hidden">Track shipment</a>
            <a href="https://merchant.example/orders">Track your order</a>
            <a href="http://carrier.example/insecure">Track shipment</a>
            <a href="https://carrier.example/current"><b>Track</b> your package</a>"#
                .into();
        let c = detect(&m);
        let shipping: Vec<_> = c
            .details
            .iter()
            .filter(|d| d.email_type == DetectedType::Shipping)
            .collect();
        assert_eq!(shipping.len(), 1);
        assert_eq!(shipping[0].action, Some(DetailAction::Open));
        assert_eq!(shipping[0].value, "https://carrier.example/current");
        assert!(c
            .details
            .iter()
            .any(|d| d.email_type == DetectedType::Order && d.value == "ABCD-1234"));

        m.html = r#"<script type="application/ld+json">{"@context":"https://schema.org","@type":"ParcelDelivery",
            "trackingUrl":"https://carrier.example/structured","trackingNumber":"TRACK123",
            "orderNumber":"ABCD-1234"}</script>"#
            .into();
        let c = detect(&m);
        let shipping: Vec<_> = c
            .details
            .iter()
            .filter(|d| d.email_type == DetectedType::Shipping)
            .collect();
        assert_eq!(shipping.len(), 1);
        assert_eq!(shipping[0].value, "https://carrier.example/structured");
    }
    #[test]
    fn mixed_support_and_named_newsletters() {
        assert_eq!(
            detect(
                &mail("Re: your invoice", "I can help with that").with_known_correspondence(true)
            )
            .kind,
            InboxKind::Personal
        );
        let mut m = mail("A note from Alex", "Hello");
        m.classification_signals = "Mailing-list identifier header present".into();
        m.known_correspondence = true;
        assert_eq!(detect(&m).kind, InboxKind::Automated);
        let mut m = mail("Account settings updated", "Your preferences changed");
        m.classification_signals = "Automatically generated message header".into();
        let c = detect(&m);
        assert_eq!(c.kind, InboxKind::Automated);
        assert!(c.types.is_empty());
    }
    #[test]
    fn codes_need_context_and_expire_without_using_wall_clock() {
        let mut m = mail("Your verification code: 123456", "Valid for 5 minutes");
        m.received_at = "2026-11-12T10:00:00.000Z".into();
        let c = detect(&m);
        assert!(c.needs_attention("2026-11-12T10:04:00.000Z"));
        assert!(!c.needs_attention("2026-11-12T10:05:00.000Z"));
        assert!(detect(&mail("Verification code", "Order 123456 from 2026"))
            .details
            .is_empty());
        assert!(detect(&mail(
            "Verification code: 123456",
            "Verification code: 654321"
        ))
        .details
        .is_empty());
    }
    #[test]
    fn repeated_codes_and_european_receipt_totals() {
        let c = detect(&mail(
            "Your verification code is 937449",
            "Your verification code is 937449",
        ));
        assert_eq!(
            c.details
                .iter()
                .filter(|d| d.label == "Code"
                    && d.value == "937449"
                    && d.action == Some(DetailAction::Copy))
                .count(),
            1
        );
        for value in [
            "€12.50",
            "EUR 12,50",
            "12,50 EUR",
            "12,50 €",
            "1.234,56 €",
            "1 234,56 EUR",
            "EUR 1,234.56",
            "USD 42.00",
            "$42.00",
            "€1\u{202f}234,56",
        ] {
            let c = detect(&mail("Purchase receipt", &format!("Total: {value}")));
            assert!(c.types.contains(&DetectedType::Receipt));
            assert!(
                c.details
                    .iter()
                    .any(|d| d.label == "Total" && d.value == value),
                "missing {value}: {:?}",
                c.details
            );
        }
        assert!(
            detect(&mail("Purchase receipt", "Total: €12.50. Thank you"))
                .details
                .iter()
                .any(|d| d.value == "€12.50")
        );
        assert!(detect(&mail("Purchase receipt", "Subtotal: EUR 9.00"))
            .details
            .is_empty());
        for value in ["EUR 12,5", "EUR 1,23,45", "12,5 €"] {
            assert!(
                detect(&mail("Purchase receipt", &format!("Total: {value}")))
                    .details
                    .is_empty(),
                "malformed {value}"
            );
        }
        let c = detect(&mail("Canceled event: Planning", "This event was canceled"));
        assert!(c.types.contains(&DetectedType::EventInvitation));
        assert!(c.attention.iter().any(|a| a.label == "Event changed"));
        assert_eq!(c.kind, InboxKind::Personal);
    }
    #[test]
    fn purchase_confirmations_are_receipts_but_replies_stay_personal() {
        for subject in [
            "Thank you for your Steam purchase!",
            "THANK YOU FOR YOUR PURCHASE",
            "Thanks for your Example Store purchase.",
            "Thanks for your recent purchase at Example",
        ] {
            let m = mail(subject, "Thank you for your recent transaction.")
                .with_known_correspondence(true);
            let c = detect(&m);
            assert_eq!(c.kind, InboxKind::Automated, "{subject}");
            assert!(c.types.contains(&DetectedType::Receipt), "{subject}");
        }
        let mut reply = mail(
            "Thank you for your Steam purchase!",
            "Can you help with this?",
        );
        reply.classification_signals = "Reply thread header present".into();
        assert_eq!(detect(&reply).kind, InboxKind::Personal);
        for subject in [
            "Re: Thank you for your Steam purchase!",
            "Can you check my Steam purchase?",
            "Thank you for your purchase advice",
        ] {
            assert_eq!(
                detect(&mail(subject, "Thanks, Alex")).kind,
                InboxKind::Personal,
                "{subject}"
            );
        }
    }
    #[test]
    fn generated_notices_branded_receipts_and_real_replies() {
        for subject in [
            "[Action required] Restore nameservers for example.test",
            "[Cloud] Payment required: Your pre-payment has been used",
            "Your service data has been exported",
            "Archive of service data requested",
            "New login to Example",
            "ChatGPT Plugin Submission Approved[opaque]",
            "Product 1.2 for iOS is now available to test.",
            "3 new opportunities for you!",
            "Your OpenCode receipt [#1647-5380]",
            "Your recent purchase at a shop",
            "Customer Invoice",
        ] {
            let m = mail(subject, "Your account notification").with_known_correspondence(true);
            assert_eq!(detect(&m).kind, InboxKind::Automated, "{subject}");
        }
        let mut reply = mail(
            "Re: Billing: Refund Request",
            "Hi, I can help with the refund.",
        )
        .with_known_correspondence(true);
        reply.classification_signals = "Reply thread header present".into();
        assert_eq!(detect(&reply).kind, InboxKind::Personal);
        assert_eq!(
            detect(&mail("Can you send the data requested?", "Thanks, Alex")).kind,
            InboxKind::Personal
        );
        let mut invoice = mail("Your invoice", "Here is the invoice we discussed.");
        invoice.subject = "Re: Your invoice".into();
        invoice.known_correspondence = true;
        assert_eq!(detect(&invoice).kind, InboxKind::Personal);
        invoice.known_correspondence = false;
        assert_eq!(detect(&invoice).kind, InboxKind::Personal);
        assert_eq!(
            detect(&mail(
                "Your invoice",
                "Hi, here is the invoice we discussed."
            ))
            .kind,
            InboxKind::Personal
        );
        assert_eq!(
            detect(&mail("Sk sent you a message", "Can we discuss the work?")).kind,
            InboxKind::Personal
        );
        assert!(detect(&mail(
            "[Action required] Restore nameservers for example.test",
            "Please review this notice"
        ))
        .attention
        .is_empty());
    }
    #[test]
    fn sender_domains_do_not_replace_message_evidence() {
        for (address, expected) in [
            ("notify@updates.example.test", InboxKind::Personal),
            (" NOTIFY@UPDATES.EXAMPLE.TEST ", InboxKind::Personal),
            ("notify@example.test", InboxKind::Personal),
            ("alex@updates.example.test", InboxKind::Personal),
            (
                "notify@updates.example.test.example.test",
                InboxKind::Personal,
            ),
            ("other-notify@updates.example.test", InboxKind::Personal),
        ] {
            for subject in ["Workspace activity", "Re: Hello", "Invitation: lunch"] {
                let mut m = mail(subject, "You have been invited").with_known_correspondence(true);
                m.from_address = address.into();
                assert_eq!(detect(&m).kind, expected, "{address}: {subject}");
                m.classification_signals = "Reply thread header present".into();
                assert_eq!(detect(&m).kind, expected, "{address}: {subject}");
            }
        }
    }
    #[test]
    fn distinguish_machine_addresses_from_shared_inboxes() {
        for sender in [
            "info",
            "INFO",
            "info+customers",
            "noreply",
            "NO-REPLY",
            "no_reply",
            "no.reply",
            "no-replies",
            "noresponse",
            "donotreply",
            "do-not-reply",
            "do_not_reply",
            "do.not.respond",
            "noreply+account",
            "noreply123",
            "no-reply.orders",
            "noreply-alerts",
            "accounts-noreply",
            "service.no-reply",
            "accounts-do-not-reply2",
            "automated",
            "automated-mail",
            "automatic-reply",
            "autoreply",
            "autoresponder",
            "unmonitored",
            "notification",
            "notifications",
            "notifications+project",
            "alerts",
            "updates",
            "newsletter",
            "newsletters",
            "news",
            "announcements",
            "bulletin",
            "digest",
            "digests-weekly",
            "reminder",
            "reminders",
            "mailing-list",
            "mailer-daemon",
            "postmaster",
            "bounce",
            "bounces+token",
            "robot",
            "bot",
        ] {
            let expected = if matches!(
                sender,
                "info"
                    | "INFO"
                    | "info+customers"
                    | "automated"
                    | "automated-mail"
                    | "automatic-reply"
                    | "updates"
                    | "news"
                    | "announcements"
                    | "bulletin"
                    | "mailing-list"
                    | "postmaster"
                    | "robot"
            ) {
                InboxKind::Personal
            } else {
                InboxKind::Automated
            };
            for subject in ["Teade", "Re: Hello", "Invitation: lunch"] {
                let mut m = mail(subject, "You have been invited").with_known_correspondence(true);
                m.from_address = format!("{sender}@example.test");
                m.classification_signals = "Reply thread header present".into();
                assert_eq!(detect(&m).kind, expected, "{sender}: {subject}");
            }
            let mut m = mail("Teade", "Teie konto");
            m.from_address = format!("{sender}@example.test");
            let c = detect(&m);
            assert_eq!(c.kind, expected, "{sender}");
            assert!(c.types.is_empty(), "{sender}");
            assert!(c.attention.is_empty(), "{sender}");
        }
        for sender in [
            "alex",
            "support",
            "billing",
            "sales",
            "information",
            "hello",
            "contact",
            "admin",
            "team",
            "orders",
            "robotics",
            "bottcher",
            "noreplyperson",
            "alex+noreply",
        ] {
            let mut m = mail("Re: Hello", "Can we talk?").with_known_correspondence(true);
            m.from_name = Some("No Reply Notifications".into());
            m.from_address = format!("{sender}@noreply.example.test");
            assert_eq!(detect(&m).kind, InboxKind::Personal, "{sender}");
        }
    }
    #[test]
    fn list_and_autoreply_headers_classify_without_sender_or_content_hints() {
        for header in [
            "List-Help: <mailto:help@example.test>",
            "List-Subscribe: <mailto:join@example.test>",
            "List-Post: NO",
            "List-Owner: <mailto:owner@example.test>",
            "List-Archive: <https://example.test/archive>",
            "Precedence: auto_reply",
            "Auto-Submitted: auto-generated; owner-email=private@example.test",
            "Auto-Submitted: auto-replied",
        ] {
            let raw = format!("{header}\r\nIn-Reply-To: <opaque@example.test>\r\n\r\nTeade");
            let parsed = mail_parser::MessageParser::default()
                .parse(raw.as_bytes())
                .unwrap();
            let mut m =
                mail("Invitation: lunch", "You have been invited").with_known_correspondence(true);
            m.classification_signals = crate::signals::classification_signals(&parsed, &[]);
            assert_eq!(detect(&m).kind, InboxKind::Automated, "{header}");
        }
        for header in [
            "Auto-Submitted: no",
            "Precedence: normal",
            "X-Auto-Response-Suppress: All",
        ] {
            let raw = format!("{header}\r\n\r\nHello");
            let parsed = mail_parser::MessageParser::default()
                .parse(raw.as_bytes())
                .unwrap();
            let mut m = mail("Hello", "Can we talk?");
            m.classification_signals = crate::signals::classification_signals(&parsed, &[]);
            assert_eq!(detect(&m).kind, InboxKind::Personal, "{header}");
        }
    }
    #[test]
    fn language_independent_delivery_and_footer_evidence_stay_message_specific() {
        let mut m = mail("Teade", "Teie konto");
        m.from_address = "no-reply@example.test".into();
        assert_eq!(detect(&m).kind, InboxKind::Automated);
        m.classification_signals = "Bulk delivery service header present".into();
        assert_eq!(detect(&m).kind, InboxKind::Automated);
        m.from_address = "alex@example.test".into();
        assert_eq!(detect(&m).kind, InboxKind::Personal);
        m.classification_signals.clear();
        m.html = "<p>News</p><a href=\"https://example.test/unsubscribe/token\">Leave</a>".into();
        assert_eq!(detect(&m).kind, InboxKind::Automated);
        m.html = "<p>Let's discuss</p><blockquote><a href=\"https://example.test/unsubscribe/token\">Leave</a></blockquote>".into();
        assert_eq!(detect(&m).kind, InboxKind::Personal);
        m.html.clear();
        m.classification_signals = "Gmail category: Promotions".into();
        assert_eq!(detect(&m).kind, InboxKind::Automated);
        m.classification_signals.clear();
        m.body_text = "Gmail category: Promotions Bulk delivery service header present".into();
        assert_eq!(detect(&m).kind, InboxKind::Personal);
    }
    #[test]
    fn document_generators_need_attachment_metadata_and_replies_remain_visible() {
        for agent in [
            "SAP NetWeaver 758",
            "Quadient Inspire Designer MIME",
            "OpenText Exstream",
        ] {
            let raw = format!("From: billing@example.test\r\nX-Mailer: {agent}\r\nContent-Type: multipart/mixed; boundary=doc\r\n\r\n--doc\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nTeade\r\n--doc\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=document.pdf\r\n\r\nsynthetic-not-a-pdf\r\n--doc--\r\n");
            let parsed = mail_parser::MessageParser::default()
                .parse(raw.as_bytes())
                .unwrap();
            let mut m = mail("Teade", "Teie dokument");
            m.classification_signals = crate::signals::classification_signals(&parsed, &[]);
            assert_eq!(detect(&m).kind, InboxKind::Automated, "{agent}");
            assert!(detect(&m).types.is_empty());
            let ordinary = raw.replace(agent, "Microsoft Outlook 16");
            let parsed = mail_parser::MessageParser::default()
                .parse(ordinary.as_bytes())
                .unwrap();
            m.classification_signals = crate::signals::classification_signals(&parsed, &[]);
            assert_eq!(detect(&m).kind, InboxKind::Personal);
            m.classification_signals = "Document generation application header present".into();
            assert_eq!(detect(&m).kind, InboxKind::Personal);
        }
        let mut reply = mail("Re: Your invoice", "Hi, I can help.").with_known_correspondence(true);
        reply.html = "<a href=\"https://example.test/unsubscribe/token\">Leave</a>".into();
        assert_eq!(detect(&reply).kind, InboxKind::Personal);
        let m = mail(
            "Teade",
            "X-Mailer: SAP NetWeaver 758 PDF document attachment present",
        );
        assert_eq!(detect(&m).kind, InboxKind::Personal);
    }
    #[test]
    fn html_quotes_and_untrusted_signals_do_not_create_attention() {
        let mut m = mail("Hello", "");
        m.html="<p>Let's talk.</p><blockquote>Your verification code: 123456</blockquote><script>payment failed</script>".into();
        assert_eq!(detect(&m).kind, InboxKind::Personal);
        assert_eq!(
            detect(&mail("Hello", "Automatically generated message header")).kind,
            InboxKind::Personal
        );
        assert!(
            detect(&mail("Re: code", "Thanks\n> Verification code: 123456"))
                .attention
                .is_empty()
        );
    }
    #[test]
    fn structured_flights_and_safe_links() {
        let mut m = mail("Your trip", "");
        m.html=r#"<script type="application/ld+json">{"@context":"https://schema.org","@type":"FlightReservation","reservationNumber":"ABC123","reservationStatus":"https://schema.org/ReservationCancelled"}</script><a href="https://airline.example/manage">Manage booking</a>"#.into();
        let c = detect(&m);
        assert!(c.types.contains(&DetectedType::FlightBooking));
        assert!(c.needs_attention("2026-11-12"));
        assert!(c
            .details
            .iter()
            .any(|d| d.action == Some(DetailAction::Open)));
        for url in [
            "javascript:alert(1)",
            "https://user:pass@host.test",
            "http://127.0.0.1/",
            "http://[::1]/",
            "http://localhost/",
            "file:///tmp/a",
        ] {
            assert!(!safe_link(url), "{url}");
        }
    }
    #[test]
    fn urgency_is_not_attention() {
        assert!(detect(&mail("URGENT special offer", "Sale ends tonight"))
            .attention
            .is_empty());
        assert!(
            detect(&mail("Your payment failed", "Update your payment details"))
                .needs_attention("2026-11-12")
        );
    }
}

#[cfg(test)]
#[test]
fn generated_reports_and_digests_need_corroboration_and_not_sender_identity() {
    for subject in [
        "Scheduled report: weekly usage",
        "Support chat digest",
        "Support conversation summary",
    ] {
        let mut m = tests::mail(subject, "This is an automatically generated report.");
        m.from_address = "owner@example.test".into();
        m.known_correspondence = true;
        assert_eq!(detect(&m).kind, InboxKind::Automated);
        m.body_text = "Can we discuss the scheduled report?".into();
        assert_eq!(detect(&m).kind, InboxKind::Personal);
    }
    for header in [
        "X-Auto-Generated: yes",
        "X-Autogenerated: true",
        "X-Cron-Env: <SHELL=/bin/sh>",
    ] {
        let raw = format!("{header}\r\n\r\nFixture");
        let parsed = mail_parser::MessageParser::default()
            .parse(raw.as_bytes())
            .unwrap();
        let mut m = tests::mail("Re: new sign-in", "New sign-in from a new device.");
        m.classification_signals = crate::signals::classification_signals(&parsed, &[]);
        assert_eq!(detect(&m).kind, InboxKind::Automated);
        assert!(!detect(&m).attention.is_empty());
    }
}

#[cfg(test)]
#[test]
fn billing_delivery_evidence_does_not_override_human_supplier_or_recruiter_replies() {
    let mut invoice = tests::mail("Your invoice", "Your invoice is attached.");
    invoice.from_address = "accounts@example.test".into();
    invoice.classification_signals =
        "PDF document attachment present\nBulk delivery service header present".into();
    assert_eq!(detect(&invoice).kind, InboxKind::Automated);
    invoice.classification_signals = "PDF document attachment present".into();
    assert_eq!(detect(&invoice).kind, InboxKind::Personal);
    for sender in ["support", "billing", "recruiter"] {
        for subject in ["Re: Your invoice", "Re: Interview availability"] {
            let mut reply = tests::mail(subject, "Hi, Tuesday works for me. Thanks!");
            reply.from_address = format!("{sender}@example.test");
            reply.classification_signals = "Reply thread header present".into();
            assert_eq!(detect(&reply).kind, InboxKind::Personal);
        }
    }
}

#[test]
fn conversations_require_direct_human_evidence() {
    for body in [
        "Could we talk about the project tomorrow?",
        "Tere, kas sobib kohtuda reedel kell kolm?",
    ] {
        let mut m = tests::mail("Project", body);
        assert!(detect(&m).conversation_at.is_none());
        m.direct_recipient = true;
        assert!(detect(&m).conversation_at.is_some());
        m.repeated_template = true;
        assert!(detect(&m).conversation_at.is_none());
    }
    for sender in [
        "noreply",
        "accounts-no-reply",
        "notifications",
        "do_not_reply",
        "alerts",
        "newsletter",
    ] {
        let mut m = tests::mail("Re: Welcome", "Hello, can we help with your account?");
        m.from_address = format!("{sender}@example.test");
        m.known_correspondence = true;
        m.direct_recipient = true;
        m.classification_signals = "Reply thread header present".into();
        assert_eq!(detect(&m).kind, InboxKind::Automated);
        assert!(detect(&m).conversation_at.is_none());
    }
    let mut m = tests::mail("Re: Welcome", "Your request has been received.");
    m.direct_recipient = true;
    assert!(detect(&m).conversation_at.is_none());
}
