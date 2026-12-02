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

Mutation integration contract: a separate account-local `mutation_lane` keeps
provider writes and read-back in order. Resolve and persist the original
verification scope while holding `reconciliation_lane`, release that commit lane
for provider I/O, then reacquire it before applying the result to the latest
message and persist the mutation outcome event before releasing it. Arrivals can
fetch and commit while verification is running. Refresh observations whose
captured event cursor predates a completed mutation are discarded before
metadata or checkpoint persistence. Pending operation projections keep the
archived row hidden until its exact-message outcome is established.

The recent-body worker already gives new arrivals the next bounded batch while
alternating historical work to prevent starvation. Independent arrival admission
now lets those new headers arrive even while the body worker owns `sync_lane`.
`last_successful_sync_at` records a successful provider refresh independently of
historical coverage and is retained through failures and restarts.

A confirmed browser archive is projected into the current and authorized saved
folder snapshots before its durable operation ID is discarded. The exact
account/message and confirmed revision guard this projection, so a failed list
refresh cannot restore the archived row or overwrite a later Inbox restore.
If browser storage cannot persist the projection, the ID remains available for
read-only recovery; it never admits another provider write.
