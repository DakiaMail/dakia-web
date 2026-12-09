# Substack unsubscribe investigation

## Scope and applicability

Isolated branch `codex/substack-unsubscribe` starts at upstream main
`3c5f45bd3f4aeef1f7be3c92b923e752f695193e`.
The affected server unsubscribe implementation, shared raw-mail path, and reader
component are identical at IMAP trial revision
`a54d71bbc51e63822868cd6ccb3d19ad3bb767ec` (PR #76).
The trial worktree, its branch, and live installations were not changed.

## Findings

The reader (`Conversation`), and lazy newsletter action (`MailDetails`), use
`Unsubscribe.tsx`. Its POST confirms the exact action returned by GET. The server
loads cached `unsubscribe-v1` metadata or reads raw MIME through the authorized
provider path. Header parsing accepts bracketed List-Unsubscribe URLs; a passing
DKIM signature must cover both unique list headers before enabling RFC 8058.
Without that verification or the one-click header, an ordinary sender-provided
web link remains available (supported mailto actions retain their existing
priority). No Substack-specific endpoint rewrite is needed or justified.

The HTTP executor sends one form POST with `List-Unsubscribe=One-Click`, with no
cookies, credentials, redirects, automatic retries, or response-body download.
Previously **every non-2xx response**, including redirects, method incompatibility,
rate limits and 5xx, became `request_rejected`; the UI asserted that the sender
had rejected the request. A durable claim then correctly prevented replay but
left the user with no manual fallback.

That classification/fallback defect is confirmed. The screenshot does not reveal
which HTTP response the actual Substack endpoint returned, so the specific
sender-side cause remains unverified. This change does not claim otherwise.

## Change

- Keep ordinary 4xx HTTP rejection separate from unconfirmed responses (including
  405, 408, 429, redirects and server errors). Persist `request_not_confirmed` for
  the latter. Transport uncertainty and pre-send failure retain their statuses.
- Describe historical `request_rejected` conservatively because old records
  cannot establish which response occurred.
- Offer a review dialog after a failed or uncertain one-click request, with the
  original validated header URL and visible hostname. Explain possible prior
  processing and manual-page side effects; only the user's explicit link action
  opens it. Never follow a response Location or invent a provider API endpoint.
- Never automatically repeat the POST or mark a manual visit as success. The
  success heading remains “Unsubscribe request sent,” not subscription removal.
- Restore keyboard focus through the existing Modal API.

URL/host restrictions, DNS public-address validation and pinning, authorization,
CSRF, exact-action confirmation, and atomic claim behavior remain intact.

## Public references

- [RFC 8058](https://www.rfc-editor.org/info/rfc8058/): consent, signed headers,
  form POST, no cookies/authorization, and prohibition on HTTPS redirects.
- [Substack's manual unsubscribe instructions](https://support.substack.com/hc/en-us/articles/360059788812-How-do-I-unsubscribe-from-a-free-subscription):
  email unsubscribe link opens a page with a further unsubscribe choice; account
  subscription settings are another official route.
- [Substack's delivery documentation](https://support.substack.com/hc/en-us/articles/55092108035220-Why-did-my-open-rate-drop-or-my-emails-stop-arriving-on-Substack):
  current messages support one-click; email-app unsubscribe disables publication
  email. This does not establish the behavior of any specific older message.
- [Public API documentation with a synthetic Substack-shaped link](https://quickreads.app/docs):
  corroborates the `/action/disable_email?token=...` shape used in fixtures. No
  real token or unsubscribe endpoint was retrieved or contacted.

## Verification

All tests use synthetic MIME/headers, API interception, disposable storage, or
loopback receivers. No personal mailbox, subscriber token, account configuration,
or real unsubscribe URL was accessed. No real email was sent or subscription
changed. The existing SMTP test uses only its disposable local receiver.

- Rust library unsubscribe tests: 9 passed, 1 browser fixture ignored normally.
  Includes actual local DKIM signing, header tampering, selection, unsafe actions,
  204/202 success, 400 rejection, 302/405/429/500 unconfirmed, timeout, and no replay.
- Server API unsubscribe test: passed (ownership, CSRF, exact action, claim,
  persisted statuses including `request_not_confirmed`, mailto outbox).
- Browser through the real server: passed. Controlled HTTP 204 and then 302,
  durable readback/reload, explicit manual fallback, no false success, exactly
  one POST per message; existing mailto/local-SMTP path also passes.
- Focused component tests: 9 passed, including lazy action and all persisted
  failure/uncertainty states with no writes on inspection or fallback review.
- Chrome keyboard journey in light/dark at 1480×980 and 390×500: 4 passed. Reviewed
  screenshots for layout, initial focus, Escape restoration, and manual fallback.
- Production TypeScript/Vite build passed.
- Final focused browser run: 23 passed, 1 pre-existing mobile cleanup timeout
  (reproduced unchanged on upstream main, detailed below). All 11 tests in
  `unsubscribe.spec.ts`, including the four success journeys, passed.

## Broader test limitations

The broad `playwright.unsubscribe.config.ts` run includes bulk actions,
reader-return, and spam suites: 66 passed and 18 failed before repairing the stale
branding assertion. Representative tests in **every failing group** reproduced on
an isolated checkout of unchanged upstream main: missing Category menu item,
reader-action error expectations, bulk reader Archive locator, spam-error alert,
mobile cleanup's hidden `.header-refresh`, and stale hardcoded logo checksum.
The checksum now compares the served asset to the current repository file so it
no longer prevents the existing unsubscribe success journeys from running.
The mobile cleanup timeout is at line 127 after unsubscribe and cleanup have
completed; it clicks a desktop-only refresh control at width 390. No product
behavior in those unrelated paths was changed to satisfy their tests.

Reproduce focused checks from this worktree:

```sh
cargo +1.98.0 test -p dakia-server --lib unsubscribe --offline
cargo +1.98.0 test -p dakia-server --test api unsubscribe --offline
npm test --workspace @dakia/web -- Unsubscribe.test.tsx
npm run build
# Set CHROME_PATH to the installed Chrome executable for browser commands.
npm exec --workspace @dakia/web playwright test -- --config playwright.unsubscribe.config.ts unsubscribe.spec.ts unsubscribe-cleanup.spec.ts
npm exec --workspace @dakia/web playwright test -- --config playwright.unsubscribe-backend.config.ts
```

## Minimal additional evidence, if diagnosing the particular message

No raw message, body, address, token, complete URL, or account detail is needed.
Useful sanitized indicators from an **already recorded** attempt are: HTTP status
code (or connect/timeout class), existing durable attempt status, whether
List-Unsubscribe-Post is exactly `List-Unsubscribe=One-Click`, number and scheme
of list URLs, a generic endpoint path template with opaque path/query/fragment
values removed, and whether local DKIM verification covered both unique list
headers. For a redirect, only whether Location was present and same-host or
cross-host is needed. Do not issue another request merely to obtain these.
