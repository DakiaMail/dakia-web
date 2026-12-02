# Inbox refresh ordering and capacity

Saved inbox reads use local storage and never await provider I/O. Arrival checks
have one account-local admission lane, an independent IMAP connection and read
retry budget. Historical metadata/body workers retain their existing admission
limits. An account has at most four IMAP connections: background, reader,
arrivals and IDLE. Operation deadlines are unchanged.

Arrival and historical metadata reads capture the account's durable event cursor
before provider I/O. They acquire `reconciliation_lane` before persistence and
compare that cursor again. Changed cursors discard the entire observation before
ingestion or checkpoint commit. Historical scans also recheck their scan
generation. Superseded historical pages can retry within the existing finite
scheduler budget and are not reported as provider outages.

Mutation integration contract: persist the mutation outcome event while still
holding `reconciliation_lane`. Existing mutation paths already do this. Keep
this ordering if moving archive verification out of the commit lane. A refresh
may fetch through its independent connection while verification is running, but
its commit still waits for the lane and rejects any superseded observation.
No archive result, provider verification, or row-action contract changes are
required by this patch.

The recent-body worker already gives new arrivals the next bounded batch while
alternating historical work to prevent starvation. Independent arrival admission
now lets those new headers arrive even while the body worker owns `sync_lane`.
`last_successful_sync_at` records a successful provider refresh independently of
historical coverage and is retained through failures and restarts.
