# Email-to-calendar validation

All fixtures use synthetic messages, accounts, URLs and invite IDs. No actual mailbox, target calendar or hosted instance is used.

## Contract and limits

The existing authenticated message-content response optionally includes `calendar_sources` (source label and transfer-decoded UTF-8 text). The host considers at most 128 MIME parts and four calendar sources, with 96 KiB encoded/64 KiB decoded limits per source; an additional source/oversize produces a review warning. Sources include unnamed `text/calendar` parts and named `.ics` files regardless of MIME type. Existing cached bodies can recover calendar data from saved raw MIME without another provider fetch. Legacy browser bodies without this metadata still permit manual/body drafts until refreshed.

The browser uses pinned `ical.js` and Temporal implementations. It permits at most 3,000 lines, 8,192 characters per line, nesting depth four and 12 VEVENTs per source, and retains at most 12 distinct choices. It never expands recurrence or follows URL/ATTACH resources. Original calendar files remain separate from generated personal exports. Floating times, invalid zones, missing ends and impossible dates cannot be exported unchanged. Timed personal exports use UTC; all-day ends are exclusive. ICS values are escaped and folded by UTF-8 octets. Google export has a fixed destination and no guest parameter.

Body detection is intentionally conservative: explicit ISO or English month-name dates with years, `HH:mm–HH:mm` ranges (optional am/pm) and IANA zones/UTC. It does not infer relative dates, numeric date order, missing years or ambiguous zone abbreviations. Several same-line event descriptions produce choices; more complex layouts use manual review. Quoted content suppresses automatic suggestions. Hidden HTML and tracking images are excluded, and HTML is parsed in an inert template. Structured/body agreement is compared by instant. Arbitrary hidden structured metadata and custom VTIMEZONE definitions are not trusted as scheduling authority; embedded zone rules prompt review.

Invite UID/organizer/recurrence identity, METHOD, SEQUENCE and DTSTAMP are retained as provenance. Equivalent sources combine only when scheduling and content agree. Revisions/conflicting dates remain choices. No mailbox-wide latest-version claim is made. Cancelled or recurring invites suppress normal suggestions and require explicit single-occurrence confirmation. Export UIDs are stable per source/message; there is no cross-device export ledger or provider duplicate lookup.

## Checks

- `cargo test -p dakia-server calendar --locked`: MIME transfer decoding and limits, production provider/cache/reader HTTP integration, original attachments, account authorization and legacy cache reuse without another fetch or mutation.
- `npm test --workspace @dakia/web -- src/calendar/events.test.ts`: recruiting reminder with separate date heading and range bullet, IANA conversion, equivalent inline/attached invites, instant agreement/conflicts, cancellation/recurrence/revisions, multiple choices, missing/ambiguous dates/zones, DST gap/overlap, all-day/midnight, invalid and oversized data, unsafe URLs, hidden images, escaping, stable UIDs and no guests/organizer/method/alarms/attachments in personal exports.
- `npm run test:browser --workspace @dakia/web -- calendar.spec.ts`: real Chrome reader → individual More menu → editable review → downloaded ICS; desktop/light and narrow-short/dark, keyboard focus/Tab/Escape restoration, shortcut boundaries, no automatic writes/external requests, source/original download, cancellation gating, ordinary manual entry and fresh drafts after reload. The fixed Google destination and reviewed fields are checked without navigating to a live calendar.
- Existing conversation and foreground-reader browser suites protect default reading behavior. Required CI includes the calendar browser suite.

Use the repository-supported Node version (CI uses Node 24). On Node 26, the pre-existing unit tests require disabling experimental Web Storage (`NODE_OPTIONS=--no-experimental-webstorage`).

Not verified: real mailbox MIME edge cases, the user's personal production/PWA/native instance, external Google/Apple/Outlook save/import behavior or provider-level duplicate detection. No live target is used by these tests.
