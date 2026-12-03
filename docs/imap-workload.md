# IMAP workload and scheduling

Dakia uses one provider instance per authorized account. The provider has four
bounded, reusable leases: Inbox arrivals, the Inbox IDLE listener, interactive
message reads, and shared work. Shared work includes reconciliation, search,
prefetch and mutation, and is limited by the executor as well as by the wire
lease. No IMAP connection or OAuth grant is shared across accounts. Replacing the
account provider retires pooled sockets and wakes its listener.

The reference is [Thunderbird's connection scheduler][thunderbird], which
prefers a compatible existing connection, reserves its Inbox connection, limits
total connections and queues excess work. Dakia uses the same principles
without taking its code or adding a general-purpose scheduler. A clean
authenticated connection is kept warm for up to five minutes at checkout.
Read-only jobs can release an aligned socket even after local validation fails;
a transport failure, throttle, cancellation during a command, or unexpected
protocol completion still discards it. Mutations require explicit success and
are never replayed by this policy. Each new job still checks the folder and
UIDVALIDITY on the wire instead of assuming a previously selected mailbox is
still authoritative.

[thunderbird]: https://github.com/thunderbird/thunderbird-desktop/blob/main/mailnews/imap/src/nsImapIncomingServer.cpp#L3290-L3499

## Where wire work starts

| Trigger | IMAP work and admission |
| --- | --- |
| Connect, reconnect, diagnostics / explicit probe | Open authenticated session, CAPABILITY and LIST; SMTP probe is separate. Folder discovery for account sync, compose, settings, search and MCP shares the coalesced, expiring LIST cache. |
| Inbox arrival / scheduled and explicit refresh | Dedicated read-only head checks use EXAMINE, incremental UID SEARCH, and header/meta FETCH only for new UIDs. Matching-epoch UIDNEXT can skip empty incremental searches. Never advances a historical snapshot or prunes messages. |
| Inbox IDLE and reconnect | Listener uses CAPABILITY, EXAMINE and IDLE; a new EXISTS hint starts a durable head immediately on the reserved arrival lane while the next listener runs. Flag/expunge-only responses do not trigger duplicate new-message checks. After tagged DONE the same authenticated session can renew; unsupported or failed IDLE retains scheduled polling. |
| Sent arrivals | Incremental head checks on shared lease, distinct from Inbox arrival priority and Sent history. |
| Per-folder metadata traversal | Durable page and epoch, EXAMINE and UID SEARCH/FETCH; when the provider supports it CONDSTORE/QRESYNC/changed-since or a verified MODSEQ may avoid full traversal. Gmail's stable message IDs and existing immutable metadata avoid reacquiring headers across labels; mutable labels and flags still require observations. |
| Starred discovery and warming | Uses the stored folder catalog, skips known-current verified snapshots, issues bounded FLAGGED pages with their own cursors and cooldown, then warms limited body reads. It cannot certify or prune an ordinary folder snapshot. |
| Recent reader-body warming | For rolling 90-day cache, group scoped references by folder and epoch, validate sizes, retain independently verified bodies. Missing, oversized, and length-mismatched members alone need the exact per-message path. Wire failure leaves unfinished rows pending and does not fan out into individual retries. |
| Full-text indexing / classification | Independent bounded jobs share the executor's history admission. Full text uses local indexed headers, body batches or the existing cached-first body path; classification reads a body only when needed. A body index does not widen mailbox coverage or issue a write. |
| Interactive open, attachment/download/export, reply/forward, translation and narrow content consumers | Use cached content/raw first. Required provider bytes use bounded UID size/body FETCH with response UID and epoch checks. Foreground UI reads have a reserved lease; background consumers use shared work. Gmail alternate references must belong to the same stable account/message, with explicit scoped identity recovery when needed. |
| Provider-assisted searches (web or MCP) | Local search first where available, then bounded authorized folder scans and occasional content confirmation. Identical request pages are coalesced/cached; exhaustive cross-label searches are not implied by one provider folder. |
| Read/unread, star, archive, trash, spam, move/copy, rules and bulk actions | Durable write executor resolves the current scoped message reference, selects the folder, performs UID-based operations and bounded readback. Gmail archive uses the stable Gmail ID and verified Inbox removal. Interrupted writes are fenced from automatic replay; only verification/reconciliation can determine state. |
| SMTP submission and Sent adoption/filing | SMTP is not IMAP. Once submission is acknowledged, Sent discovery/Message-ID checks and an explicit APPEND if needed use a separate filing stage. No SMTP resend to fix filing. |
| Explicit permanent message/folder deletion | Authorized operation only, with current mailbox/UID checks and targeted UID EXPUNGE where supported; folder discovery/verification remain explicit. No bulk/global EXPUNGE fallback or new deletion path. |

## Measure before tuning further

Compare similar activity windows by account key: authenticated connection
attempts/successes, reused checkouts by lane, command counts, duration and
completed wire bytes by command, timeout stage, recent reader batch
requested/fetched counts, and listener-to-head processing time. Use scheduler and
arrival outcome counts to distinguish queued, superseded or empty work from a
real provider failure. Logs contain opaque keys, fixed operation names, timing
and counts, not commands, folder names, responses, MIME, or credentials.
Confirm browser fresh-Inbox status and durable notification enqueue during both
steady mail arrival and background reconciliation before widening rollout.

Two follow-up opportunities should be driven by those measurements rather
than disabling correctness checks: reduce duplicate Gmail Starred scans when
the advertised \Flagged folder is sufficient, and improve full-text/recent
reader cache coordination for large MIME. Keep full coverage, account
retirement, confirmed mutation outcomes and notification latency as guardrails.
