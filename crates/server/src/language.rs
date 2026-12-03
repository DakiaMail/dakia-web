//! Bounded offline detection of the displayed body, independent of classification.
use scraper::{ElementRef, Html};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, VecDeque},
    sync::Mutex,
};
#[cfg(test)]
#[path = "language_browser_tests.rs"]
mod browser_tests;

#[derive(Default)]
pub(crate) struct Detector(Mutex<VecDeque<([u8; 32], Option<String>)>>);
impl Detector {
    #[cfg(test)]
    pub(crate) fn detect(&self, account: &str, id: &str, text: &str, html: &str) -> Option<String> {
        self.detect_with_hint(account, id, text, html, None)
    }
    pub(crate) fn detect_with_hint(
        &self,
        account: &str,
        id: &str,
        text: &str,
        html: &str,
        hint: Option<&str>,
    ) -> Option<String> {
        // Retain bounded digests/results, never additional copies of mail.
        let mut hash = Sha256::new();
        for part in [account, id, text, html, hint.unwrap_or("")] {
            hash.update(part.len().to_le_bytes());
            hash.update(part.as_bytes());
        }
        let key = hash.finalize().into();
        if let Some((_, value)) = self.0.lock().unwrap().iter().find(|(k, _)| *k == key) {
            return value.clone();
        }
        let result = resolve_body(text, html, hint);
        let mut cache = self.0.lock().unwrap();
        if cache.len() == 256 {
            cache.pop_front();
        }
        cache.push_back((key, result.clone()));
        result
    }
}

fn boilerplate(line: &str) -> bool {
    let line = line.trim().to_lowercase();
    [
        "unsubscribe",
        "loobu tellimusest",
        "you received this email",
        "you are receiving this",
        "this email is intended",
        "this message is confidential",
        "all rights reserved",
        "manage your preferences",
        "view in browser",
        "view this email in your browser",
    ]
    .iter()
    .any(|prefix| line.starts_with(prefix))
        || line.starts_with('©')
        || (line.starts_with("on ") && line.ends_with("wrote:"))
}

pub(crate) fn detect(text: &str) -> Option<String> {
    let bounded: String = text.chars().take(10_000).collect();
    let mut sample = String::new();
    let mut letters = 0;
    for line in bounded.lines() {
        if line.trim_start().starts_with('>') {
            continue;
        }
        if boilerplate(line) {
            // Browser links at the start are not the end of the message.
            if letters >= 48 {
                break;
            }
            continue;
        }
        letters += line.chars().filter(|c| c.is_alphabetic()).count();
        sample.push_str(line);
        sample.push(' ');
    }
    if sample.chars().filter(|c| c.is_alphabetic()).count() < 48 {
        return None;
    }
    let info = whatlang::detect(&sample)?;
    if !info.is_reliable() || info.confidence() < 0.7 {
        return None;
    }
    // The translation registry uses ISO-639-1; whatlang returns ISO-639-3.
    let code = match info.lang().code() {
        "eng" => "en",
        "est" => "et",
        "ara" => "ar",
        "cmn" => "zh",
        "jpn" => "ja",
        "bul" => "bg",
        "ben" => "bn",
        "cat" => "ca",
        "ces" => "cs",
        "dan" => "da",
        "deu" => "de",
        "ell" => "el",
        "spa" => "es",
        "pes" => "fa",
        "fin" => "fi",
        "fra" => "fr",
        "guj" => "gu",
        "heb" => "he",
        "hin" => "hi",
        "hrv" => "hr",
        "hun" => "hu",
        "ind" => "id",
        "ita" => "it",
        "kan" => "kn",
        "kor" => "ko",
        "lit" => "lt",
        "lav" => "lv",
        "mal" => "ml",
        "nob" => "nb",
        "nld" => "nl",
        "pol" => "pl",
        "por" => "pt",
        "ron" => "ro",
        "rus" => "ru",
        "slk" => "sk",
        "slv" => "sl",
        "srp" => {
            if info.script() == whatlang::Script::Cyrillic {
                "sr-Cyrl"
            } else {
                "sr-Latn"
            }
        }
        "swe" => "sv",
        "tam" => "ta",
        "tel" => "te",
        "tha" => "th",
        "tur" => "tr",
        "ukr" => "uk",
        "vie" => "vi",
        _ => return None,
    };
    Some(code.to_owned())
}

// Validate the complete BCP 47 tag, preserving scripts and regions. In particular,
// sr-Latn and sr-Cyrl must not become the same source language.
fn language_tag(value: &str) -> Option<String> {
    let tag = value.trim().parse::<language_tags::LanguageTag>().ok()?;
    tag.validate().ok()?;
    let primary = tag.primary_language().to_ascii_lowercase();
    if matches!(primary.as_str(), "und" | "mul" | "zxx") || primary.starts_with("x-") {
        return None;
    }
    Some(tag.to_string())
}
fn same_language(a: &str, b: &str) -> bool {
    let (Ok(a), Ok(b)) = (
        a.parse::<language_tags::LanguageTag>(),
        b.parse::<language_tags::LanguageTag>(),
    ) else {
        return false;
    };
    a.primary_language()
        .eq_ignore_ascii_case(b.primary_language())
        && match (a.script(), b.script()) {
            (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
            _ => true,
        }
}

/// Use exactly the MIME part displayed by body_html(0)/body_text(0), including
/// mail-parser's generated HTML for plain mail. Never inspect a different alternative.
/// Both Graph ($value) and IMAP already supply this raw MIME; no new provider calls.
pub(crate) fn mime_hint(parsed: &mail_parser::Message<'_>, html: bool) -> Option<String> {
    use mail_parser::{HeaderName, MessagePart};
    fn header(part: &MessagePart<'_>) -> Option<Option<String>> {
        let headers: Vec<_> = part
            .headers
            .iter()
            .filter(|h| h.name == HeaderName::ContentLanguage)
            .collect();
        if headers.is_empty() {
            return None;
        }
        if headers.len() != 1 {
            return Some(None);
        }
        let value = &headers[0].value;
        let tags: Vec<_> = if let Some(list) = value.as_text_list() {
            list.iter().map(|s| s.as_ref()).collect()
        } else {
            return Some(None);
        };
        Some(if tags.len() == 1 {
            language_tag(tags[0])
        } else {
            None
        })
    }
    let part_id = if html {
        parsed.html_body.first()
    } else {
        parsed.text_body.first()
    }?;
    let part = parsed.parts.get(*part_id as usize)?;
    let root = parsed.parts.first()?;
    // multipart/multilingual contains separate language versions, not one body.
    // Check the selected part's ancestry, including nested multilingual containers.
    use mail_parser::{MimeHeaders, PartType};
    let mut current = *part_id;
    for _ in 0..64 {
        let selected = parsed.parts.get(current as usize)?;
        if selected.content_type().is_some_and(|t| {
            t.c_type.eq_ignore_ascii_case("multipart")
                && t.c_subtype
                    .as_deref()
                    .is_some_and(|s| s.eq_ignore_ascii_case("multilingual"))
        }) {
            return None;
        }
        let parent = parsed
            .parts
            .iter()
            .enumerate()
            .find_map(|(id, part)| match &part.body {
                PartType::Multipart(children) if children.contains(&current) => Some(id as u32),
                _ => None,
            });
        match parent {
            Some(id) if id != current => current = id,
            _ => break,
        }
    }
    if let Some(hint) = header(part) {
        return hint;
    }
    header(root).flatten()
}

fn style<'a>(element: ElementRef<'a>, property: &str) -> Option<String> {
    // Inline declarations are bounded by the HTML input limit. Last declaration
    // wins, with !important taking precedence within the same inline style.
    let mut result = None;
    let mut important = false;
    for declaration in element.value().attr("style").unwrap_or("").split(';') {
        let Some((key, value)) = declaration.split_once(':') else {
            continue;
        };
        if !key.trim().eq_ignore_ascii_case(property) {
            continue;
        }
        let value = value.trim().to_ascii_lowercase();
        let is_important = value.ends_with("!important");
        if !important || is_important {
            result = Some(value.trim_end_matches("!important").trim().to_owned());
            important = is_important;
        }
    }
    result
}
fn excluded(element: ElementRef<'_>) -> bool {
    let value = element.value();
    if matches!(
        value.name(),
        "head"
            | "script"
            | "style"
            | "template"
            | "noscript"
            | "svg"
            | "blockquote"
            | "footer"
            | "nav"
    ) || value.attr("hidden").is_some()
        || value
            .attr("aria-hidden")
            .is_some_and(|s| s.eq_ignore_ascii_case("true"))
        || style(element, "display").as_deref() == Some("none")
        || style(element, "mso-hide").as_deref() == Some("all")
        || style(element, "opacity").is_some_and(|s| {
            s.trim_end_matches('%')
                .parse::<f64>()
                .is_ok_and(|v| v <= 0.0)
        })
    {
        return true;
    }
    let labels = format!(
        "{} {}",
        value.attr("class").unwrap_or(""),
        value.attr("id").unwrap_or("")
    )
    .to_lowercase();
    labels.split(|c: char| !c.is_alphanumeric()).any(|part| {
        matches!(
            part,
            "preheader" | "preview" | "footer" | "unsubscribe" | "legal" | "signature"
        )
    }) || labels.contains("gmail_quote")
        || labels.contains("yahoo_quoted")
        || labels.contains("moz-cite")
}
fn visible(ancestors: &[ElementRef<'_>]) -> bool {
    if ancestors.iter().any(|e| excluded(*e)) {
        return false;
    }
    let mut visible = true;
    let mut zero_font = false;
    let mut root_zero_font = false;
    for element in ancestors.iter().rev() {
        match style(*element, "visibility").as_deref() {
            Some("hidden" | "collapse") => visible = false,
            Some("visible" | "initial") => visible = true,
            _ => {}
        }
        if let Some(size) = style(*element, "font-size") {
            let split = size
                .find(|c: char| !c.is_ascii_digit() && c != '.')
                .unwrap_or(size.len());
            let (number, unit) = size.split_at(split);
            if let Ok(number) = number.parse::<f64>() {
                if number == 0.0 {
                    zero_font = true;
                } else if unit == "rem" {
                    zero_font = root_zero_font;
                } else if number > 0.0
                    && matches!(
                        unit,
                        "px" | "pt"
                            | "pc"
                            | "in"
                            | "cm"
                            | "mm"
                            | "q"
                            | "vw"
                            | "vh"
                            | "vmin"
                            | "vmax"
                    )
                {
                    zero_font = false;
                }
                // em, %, ex and ch remain zero when inherited from a zero font.
            } else if matches!(
                size.as_str(),
                "initial"
                    | "medium"
                    | "small"
                    | "large"
                    | "x-small"
                    | "x-large"
                    | "xx-small"
                    | "xx-large"
            ) {
                zero_font = false;
            }
        }
        if element.value().name() == "html" {
            root_zero_font = zero_font;
        }
    }
    visible && !zero_font
}
fn letters(text: &str) -> usize {
    text.chars().filter(|c| c.is_alphabetic()).count()
}

fn mixed_text(sample: &str) -> bool {
    // Reliable substantial blocks provide evidence of mixed content even when
    // a detector returns a confident result for their concatenation.
    let mut weights = BTreeMap::<String, usize>::new();
    for line in sample.lines() {
        let mut runs = BTreeMap::<String, usize>::new();
        for sentence in line.split_inclusive(['.', '!', '?', '。', '！', '？']) {
            let chars: Vec<_> = sentence.chars().collect();
            for chunk in chars.chunks(600) {
                let text: String = chunk.iter().collect();
                let count = letters(&text);
                if count >= 48 {
                    if let Some(tag) = detect(&text) {
                        *runs.entry(tag).or_default() += count;
                    }
                }
            }
        }
        if runs.values().sum::<usize>() < 80 {
            if let Some(tag) = detect(line) {
                *weights.entry(tag).or_default() += letters(line);
            }
        } else {
            for (tag, count) in runs {
                *weights.entry(tag).or_default() += count;
            }
        }
    }
    let total: usize = weights.values().sum();
    weights
        .values()
        .filter(|&&n| n >= 80 && n * 4 >= total)
        .count()
        > 1
}
#[cfg(test)]
fn detect_body(text: &str, html: &str) -> Option<String> {
    resolve_body(text, html, None)
}
fn resolve_body(text: &str, html: &str, mime: Option<&str>) -> Option<String> {
    let mut sample = String::new();
    let mut declared = BTreeMap::<String, usize>::new();
    if html.trim().is_empty() {
        // Plain replies and signatures use the same exclusions as detection.
        for line in text.chars().take(10_000).collect::<String>().lines() {
            if line.trim_start().starts_with('>') {
                continue;
            }
            if boilerplate(line) {
                if letters(&sample) >= 48 {
                    break;
                } else {
                    continue;
                }
            }
            sample.push_str(line);
            sample.push('\n');
        }
    } else {
        let bounded: String = html.chars().take(256_000).collect();
        let document = Html::parse_document(&bounded);
        let mut previous_block = None;
        for node in document.tree.root().descendants().take(16_384) {
            let Some(value) = node.value().as_text() else {
                continue;
            };
            let ancestors: Vec<_> = node
                .ancestors()
                .filter_map(ElementRef::wrap)
                .take(65)
                .collect();
            if ancestors.len() > 64 {
                return None;
            }
            if !visible(&ancestors) || boilerplate(value) {
                continue;
            }
            let block = ancestors
                .iter()
                .find(|e| {
                    matches!(
                        e.value().name(),
                        "p" | "div" | "td" | "li" | "h1" | "h2" | "h3" | "section" | "body"
                    )
                })
                .map(|e| e.id());
            if block != previous_block {
                sample.push('\n');
                previous_block = block;
            }
            sample.push_str(value);
            sample.push(' ');
            // Nearest declaration wins. An empty/invalid lang resets inheritance;
            // HTML lang takes precedence over xml:lang on the same element.
            if let Some(value_lang) = ancestors.iter().find_map(|e| {
                e.value()
                    .attr("lang")
                    .or_else(|| e.value().attr("xml:lang"))
            }) {
                if let Some(tag) = language_tag(value_lang) {
                    *declared.entry(tag).or_default() += letters(value);
                }
            }
            if sample.len() > 40_000 {
                break;
            }
        }
    }
    let total = letters(&sample);
    if total < 16 || mixed_text(&sample) {
        return None;
    }
    // Region variants share coverage, but explicit scripts remain distinct.
    let mut coverage = BTreeMap::<String, (usize, String)>::new();
    for (tag, weight) in &declared {
        let parsed = tag.parse::<language_tags::LanguageTag>().ok()?;
        let key = parsed
            .script()
            .map(|script| format!("{}-{script}", parsed.primary_language()))
            .unwrap_or_else(|| parsed.primary_language().to_owned());
        let entry = coverage.entry(key.clone()).or_insert((0, tag.clone()));
        entry.0 += weight;
        if entry.1 != *tag {
            entry.1 = key;
        }
    }
    let declaration = coverage
        .values()
        .filter(|(weight, _)| *weight * 5 >= total * 4)
        .max_by_key(|(weight, _)| *weight)
        .map(|(_, tag)| tag.as_str());
    let identified = detect(&sample);
    // Firefox's createLangTags arbitration: corroboration keeps the declared tag;
    // reliable contradictory visible text wins; abstention keeps meaningful lang.
    if let Some(identified) = identified {
        return Some(
            declaration
                .filter(|tag| same_language(tag, &identified))
                .unwrap_or(&identified)
                .to_owned(),
        );
    }
    if let Some(tag) = declaration {
        return Some(tag.to_owned());
    }
    // Conflicting or partial scoped declarations cannot be repaired by a weak
    // whole-message hint. MIME is only a fallback for substantive visible text.
    if !declared.is_empty() {
        return None;
    }
    mime.and_then(language_tag)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(serde::Deserialize)]
    pub(super) struct Fixture {
        pub(super) name: String,
        pub(super) text: String,
        pub(super) html: String,
        pub(super) expected: Option<String>,
        #[serde(default)]
        pub(super) raw: Option<String>,
    }
    pub(super) fn fixtures() -> Vec<Fixture> {
        serde_json::from_str(include_str!(
            "../../../apps/web/browser/fixtures/translation-bodies.json"
        ))
        .unwrap()
    }
    fn detect_fixture(detector: &Detector, account: &str, body: &Fixture) -> Option<String> {
        let parsed = body
            .raw
            .as_deref()
            .and_then(|raw| mail_parser::MessageParser::default().parse(raw.as_bytes()));
        let hint = parsed
            .as_ref()
            .and_then(|parsed| mime_hint(parsed, !body.html.is_empty()));
        detector.detect_with_hint(account, "same-id", &body.text, &body.html, hint.as_deref())
    }
    #[test]
    fn displayed_body_fixtures_and_scoped_revision_cache() {
        let detector = Detector::default();
        for body in fixtures() {
            assert_eq!(
                detect_fixture(&detector, "a", &body),
                body.expected,
                "cold {}",
                body.name
            );
            assert_eq!(
                detect_fixture(&detector, "a", &body),
                body.expected,
                "warm {}",
                body.name
            );
            assert_eq!(
                detect_fixture(&detector, "b", &body),
                body.expected,
                "account {}",
                body.name
            );
        }
        for i in 0..300 {
            detector.detect("a", &i.to_string(), "", "");
        }
        assert_eq!(detector.0.lock().unwrap().len(), 256);
        for body in fixtures() {
            assert_eq!(detect_fixture(&detector, "a", &body), body.expected);
        }
    }
    #[test]
    fn body_detection_timing() {
        use std::time::Instant;
        for body in fixtures() {
            let detector = Detector::default();
            let start = Instant::now();
            let result = detector.detect("timing", &body.name, &body.text, &body.html);
            let cold = start.elapsed().as_secs_f64() * 1000.0;
            let start = Instant::now();
            for _ in 0..100 {
                assert_eq!(
                    detector.detect("timing", &body.name, &body.text, &body.html),
                    result
                );
            }
            println!(
                "{} cold_ms={cold:.4} warm_mean_ms={:.4}",
                body.name,
                start.elapsed().as_secs_f64() * 10.0
            );
        }
    }
    #[test]
    fn bcp47_validates_scripts_and_rejects_ambiguous_tags() {
        for (input, expected) in [
            ("de-de", Some("de-DE")),
            ("sr-Latn", Some("sr-Latn")),
            ("sr-Cyrl", Some("sr-Cyrl")),
            ("zh-Hant-TW", Some("zh-Hant-TW")),
            ("und", None),
            ("mul", None),
            ("zxx", None),
            ("x-private", None),
            ("en_XX", None),
            ("en-AB", None),
            ("en,de", None),
            ("nonsense", None),
        ] {
            assert_eq!(language_tag(input).as_deref(), expected, "{input}");
        }
        assert!(!same_language("sr-Latn", "sr-Cyrl"));
        assert!(same_language("de-DE", "de"));
    }
    #[test]
    fn inherited_styles_and_scoped_coverage() {
        let de = fixtures()
            .into_iter()
            .find(|b| b.name == "german")
            .unwrap()
            .text;
        for size in ["0", "0px", "0pt", "0.0em", "0%"] {
            assert_eq!(detect_body("", &format!("<div style='font-size:{size}' lang='de'><div style='font-size:16px'>{de}</div></div>")), Some("de".into()));
            assert_eq!(detect_body("", &format!("<div style='font-size:{size}' lang='de'><div style='font-size:100%'>{de}</div></div>")), None);
        }
        for hidden in ["display:none", "opacity:0.00", "opacity:0%", "mso-hide:all"] {
            assert_eq!(detect_body("", &format!("<div style='{hidden}' lang='de'><div style='display:block;visibility:visible;font-size:16px'>{de}</div></div>")), None);
        }
        assert_eq!(detect_body("", &format!("<html style='font-size:0'><body><div style='font-size:1rem'>{de}</div></body></html>")), None);
        assert_eq!(detect_body("", &format!("<html><body style='font-size:0'><div style='font-size:1rem'>{de}</div></body></html>")), Some("de".into()));
        assert_eq!(
            detect_body(
                "",
                "<div lang='de-DE'>Vielen Dank.</div><div lang='de-AT'>Guten Morgen.</div>"
            ),
            Some("de".into())
        );
        let short = "Vielen Dank für Ihre Nachricht.";
        assert_eq!(
            detect_body(
                "",
                &format!("<div lang='en'><div lang='de'>{short}</div></div>")
            ),
            Some("de".into())
        );
        assert_eq!(
            detect_body("", &format!("<div lang='de'><p lang=''>{short}</p></div>")),
            None
        );
        assert_eq!(
            detect_body(
                "",
                &format!("<div lang='de'><p lang='invalid-tag'>{short}</p></div>")
            ),
            None
        );
        assert_eq!(
            detect_body("", &format!("<p lang='en' xml:lang='de'>{short}</p>")),
            Some("en".into())
        );
        assert_eq!(resolve_body("", "<p lang='de'>Vielen Dank für Ihre Nachricht.</p><p lang='fr'>Merci pour votre message.</p>", Some("en")), None);
        assert_eq!(
            resolve_body(
                "",
                "<div hidden lang='de'>Vielen Dank für Ihre Nachricht.</div>",
                Some("de")
            ),
            None
        );
    }
    #[test]
    fn selected_mime_part_precedes_unambiguous_whole_message_hint() {
        fn hint(raw: &str) -> Option<String> {
            let parsed = mail_parser::MessageParser::default()
                .parse(raw.as_bytes())
                .unwrap();
            mime_hint(&parsed, true)
        }
        for (headers, expected) in [
            ("Content-Language: de-DE", Some("de-DE")),
            ("Content-Language: de, en", None),
            ("Content-Language: invalid-tag", None),
            ("Content-Language: de\r\nContent-Language: en", None),
        ] {
            assert_eq!(
                hint(&format!(
                    "Content-Type: text/plain\r\n{headers}\r\n\r\nVielen Dank für Ihre Nachricht."
                ))
                .as_deref(),
                expected
            );
        }
        let raw = |whole: &str, selected: &str| {
            format!("MIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=parts\r\n{whole}\r\n\r\n--parts\r\nContent-Type: text/plain\r\nContent-Language: en\r\n\r\nPlease review the meeting documents.\r\n--parts\r\nContent-Type: text/html\r\n{selected}\r\n\r\n<p>Vielen Dank für Ihre Nachricht.</p>\r\n--parts--\r\n")
        };
        assert_eq!(
            hint(&raw("Content-Language: en", "Content-Language: de")),
            Some("de".into())
        );
        assert_eq!(hint(&raw("Content-Language: de", "")), Some("de".into()));
        assert_eq!(hint(&raw("Content-Language: de, en", "")), None);
        assert_eq!(
            hint(&raw("Content-Language: de", "Content-Language: de, en")),
            None
        );
        assert_eq!(
            hint(&raw(
                "Content-Language: de",
                "Content-Language: invalid-tag"
            )),
            None
        );
        let multilingual = raw("Content-Language: de", "")
            .replace("multipart/alternative", "multipart/multilingual");
        assert_eq!(hint(&multilingual), None);
        let nested = format!("MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=outer\r\nContent-Language: de\r\n\r\n--outer\r\n{multilingual}\r\n--outer--\r\n");
        assert_eq!(hint(&nested), None);
        let detector = Detector::default();
        for tag in ["de", "fr", "sr-Latn"] {
            assert_eq!(
                detector
                    .detect_with_hint(
                        "a",
                        "same",
                        "Vielen Dank für Ihre Nachricht.",
                        "",
                        Some(tag)
                    )
                    .as_deref(),
                Some(tag)
            );
        }
        assert_eq!(resolve_body("OK", "", Some("de")), None);
        let en = "Please review the attached meeting notes before our discussion tomorrow. We will confirm the final project schedule and answer any remaining questions together.";
        assert_eq!(resolve_body(en, "", Some("de")), Some("en".into()));
    }
    #[test]
    fn english_main_is_not_overridden_by_foreign_footer() {
        let body = "Please review the attached meeting notes before our discussion tomorrow. We will confirm the final project schedule and answer any remaining questions together.\n\nLoobu tellimusest. See kiri on mõeldud ainult adressaadile. Palun kustutage see kiri, kui saite selle ekslikult.";
        assert_eq!(detect(body), Some("en".into()));
    }
    #[test]
    fn browser_preamble_does_not_discard_the_actual_body() {
        let body = fixtures()
            .into_iter()
            .find(|f| f.expected.as_deref() == Some("et"))
            .unwrap();
        assert_eq!(
            detect_body(
                "",
                &format!("<a>View this email in your browser</a>{}", body.html)
            ),
            Some("et".into())
        );
    }
    #[test]
    fn fractional_visible_styles_are_not_hidden_preheaders() {
        let body = fixtures()
            .into_iter()
            .find(|f| f.expected.as_deref() == Some("et"))
            .unwrap();
        assert_eq!(
            detect_body(
                "",
                &format!(
                    "<div style='opacity:0.9;font-size:0.9em'>{}</div>",
                    body.html
                )
            ),
            Some("et".into())
        );
    }
    #[test]
    fn reliable_english_only_not_short_or_unknown() {
        assert_eq!(detect("Please review the attached meeting notes before our discussion tomorrow. We will confirm the final project schedule and answer any remaining questions together."), Some("en".into()));
        for sample in [
            "",
            "OK",
            "Hello world",
            "123456 !!!",
            "Tere!",
            "会议明天开始",
        ] {
            assert_eq!(detect(sample), None, "{sample}");
        }
        assert_ne!(detect("Tere hommikust! Palun vaadake enne homset koosolekut läbi lisatud dokumendid. Me arutame projekti järgmisi samme ja vastame kõikidele küsimustele."), Some("en".into()));
        assert_ne!(detect("يرجى مراجعة المستندات المرفقة قبل اجتماع الغد. سوف نناقش الخطوات التالية للمشروع ونجيب على جميع الأسئلة المتبقية."), Some("en".into()));
    }
    #[test]
    fn ignores_quoted_history_and_retains_controls_for_mixed_text() {
        assert_eq!(detect("Tere!\n> Please review the attached meeting notes before our discussion tomorrow. We will confirm the final project schedule together."), None);
        let mixed = format!("Tere hommikust! Palun vaadake enne homset koosolekut läbi lisatud dokumendid.\n{}", "This email is intended for the named recipient only. Please contact our support team if you have received this message by mistake. ".repeat(8));
        assert_ne!(detect(&mixed), Some("en".into()));
    }
}
