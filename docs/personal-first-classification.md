# How Conversations works

**All** is the full inbox and the default for new users. **Conversations** is a narrower view of the same mail. A first message can qualify before you reply. If Dakia is unsure, the message stays in All. Read status, stars, detected types and **Needs attention** are separate from membership in Conversations.

## What qualifies

- A direct message can qualify through a specific request, an introduction, a scheduling proposal or original writing from an established correspondent. A greeting and a question mark alone are insufficient. Dakia discounts quoted replies, forwarded text, signatures and links when looking for human wording.
- A group note can qualify when the account appears among up to 32 To recipients and the note shows people coordinating plans. A first-person request to join or apply can also qualify when sent to a single forwarded address. Language coverage varies. The rules include English and Estonian examples.
- Dakia recognizes some buyer messages relayed by okidoki and organizer instructions sent through Luma. Generic event surveys and marketplace alerts stay in All. Other platforms may still require a manual correction.
- A matching participant in Sent and an incoming message linked through a mail reference or Gmail thread can establish an exchange. A subject match by itself never establishes a conversation.
- No-reply addresses, list headers, automatic replies, repeated report templates and common ticket acknowledgments help screen out automated mail. Shared addresses such as support and billing can still send human replies.
- The inbox shows one row per known thread. Replies in Sent can move it up. A later machine notice does not advance the conversation time. Opening the row still shows the whole thread. Archiving or snoozing the inbox messages removes them from the view.

For example, after you contact support, an automatic ticket receipt stays in All. A human response can appear in Conversations. When you reply, the thread stays visible while it has a qualifying inbox message.

## Corrections

Use **More actions → Inbox tab** to show or remove a message, restore automatic classification, or remember a sender preference. Removing an open inbox conversation also excludes its other known qualifying inbox messages. Restoring automatic classification clears exclusions on those known inbox messages. Sender preferences apply to that address within one account. Changing a sender preference clears the selected message’s override and preserves overrides on other messages. No prompt is required for new senders.

## Implementation

[Bundled rules](../crates/inference/rules/classification.json) run locally on the server. They use bounded message text, parsed headers, provider labels when available, and up to 20 recent messages from the same sender. The recurring subject check discounts mailbox copies using stored message identifiers and delivery times. The conversation check uses locally stored Sent evidence. It requires no additional provider searches or model download. Normal content synchronization still applies.

The `conversations-2` policy requeues older classifications through the existing background worker. All stays available during processing. Message and sender choices, detected type corrections and attention dismissals survive. Automatic decisions without enough evidence stay out of Conversations, including pending and failed classifications.

The inbox query uses `conversations=true` and pages by `classification.conversation_at` and message ID. The message’s original date remains unchanged. The legacy `personal` value alone does not establish membership. The All filters use `email_type` or `transactions=true` independently of conversation membership.

Corrections use the existing idempotent operations endpoint:

- `inbox_kind`: optional `value` (`personal` or `automated`) and `sender` boolean. A null value clears the selected scope. An explicit sender choice also clears the selected message override so that choice applies immediately. Other individual message overrides remain authoritative.
- `detected_type`: a type `value` and `present` boolean.
- `attention`: optional boolean `value`; false dismisses, true marks, null restores automatic attention.

Precedence is message override, account-specific normalized exact-sender preference, automatic result. Dismissals and type corrections survive reprocessing. Attention is independent of type corrections. Codes use stated relative expiry where supported, otherwise a 15-minute display cutoff from receipt. This cutoff does not assert that a code is invalid. Unresolved payment failures and cancellations remain until dismissed or moved out of the inbox.

## Verification

Run the inference, storage and server tests, plus the web tests. The browser fixture in `apps/web/browser/personal-first-backend.spec.ts` covers the two views, keyboard corrections, attention and filters. Check new contacts, mixed support threads, automatic replies and multilingual requests before changing the policy. Increment the revision when changing automatic decisions.
