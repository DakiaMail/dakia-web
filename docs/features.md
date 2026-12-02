# Features

Dakia brings your existing mailboxes into one app. Connect Gmail with Google sign-in or an app password, Outlook.com and Microsoft 365 with Microsoft sign-in, or another provider through IMAP/SMTP. Start with [getting started](getting-started.md).

## Personal and Automated

The inbox starts with **Personal**. **Automated** keeps generated mail together, and **All** shows both. Dakia remembers your last inbox tab. Read messages stay in their tab, and uncertain mail stays in Personal.

![Personal inbox with a conversation open](images/personal.webp)

Automated has filters for Transactions, Orders, Shipping, Invitations, Codes, Flights, Newsletters, Offers, and Security alerts. **Transactions** includes receipts and invoices. Types can overlap, so an order confirmation can also appear under Shipping when both are detected.

![Automated mail with type filters and a receipt open](images/automated.webp)

Use **More actions** in a message to correct Personal/Automated, remember or forget a sender preference for that mailbox, edit detected types, or change attention. An individual message correction takes priority over a sender preference. Classification runs on your server with local rules. Detection is best effort, especially outside English; see the [classification reference](personal-first-classification.md).

## Email to calendar

Open an individual message’s **More → Add to calendar**, or choose **Review** beside a clear **Event found** suggestion. Edit the title, dates, time zone, location, meeting link and description, then **Download ICS** or **Open in Google Calendar**. The draft has no guests and does not send invitations or RSVP. Opening Google Calendar sends the reviewed fields to Google; finish saving there. Dakia cannot confirm the save or check for existing events.

Calendar MIME parts and `.ics` attachments are read with bounded local parsing. Equivalent copies are combined. Without a usable invite, English month-name dates with an explicit year or ISO dates, a colon-formatted time range, and a named IANA zone can prefill the draft from the visible body. Missing, relative or ambiguous dates need manual entry. DST gaps and repeated hours block export until corrected; no browser zone is assumed.

Review source details when several events, conflicting times, revisions, cancellations or recurrence are present. **Source and original invite** retains the organizer’s original calendar file. Personal copies do not follow organizer updates. Recurring or cancelled invites require explicit confirmation to copy one occurrence; series rules are not silently copied. Dakia cannot establish which message is the latest invite across a mailbox. A stable export UID helps repeat imports, but calendar clients can still create duplicates.

See [calendar behavior and validation](testing/email-to-calendar.md) for limits and verification coverage.

## Needs attention

Important items can surface above every inbox tab, including when they are Automated. **Needs attention** in the sidebar gives them a separate view. Examples include verification codes, flight changes, and payment problems. Where Dakia finds useful details, copy a code or open a labelled link directly from the list.

![Attention view with a verification code and cancelled flight](images/attention.webp)

Reading doesn't dismiss attention. Dismiss it explicitly, snooze it, or archive it when finished. Attention covers mail received in the last 30 days. Code highlighting expires at a detected expiry or after 15 minutes when none is found; this doesn't determine whether the code itself is valid. Detection doesn't make payments or respond to invitations for you.

## Translation on your device

Choose **Translate to English** in a message and switch between the translation and original. On-device translation runs in your browser. Its first use downloads a language pack; saved packs can be reused after reloads and browser restarts, including offline when the message and session are already available.

![Real on-device translation of an Estonian message](images/translation.webp)

The installation owner chooses **On devices**, **On devices with host fallback**, or **On the host** in **Workspace → Translation**. Server translation is the default. Everyone can remove saved language packs from their own browser. See [translation settings](on-device-translation.md) for supported behavior and storage limits.

## Search and conversations

Search by meaning is enabled automatically when Dakia has at least 8 GB RAM and 4 CPUs allocated to it, including container limits. An administrator can choose Automatic, On, or Off in Workspace → Search; changes take effect without a restart. On overrides the resource check. Off releases the search models and keeps the existing semantic index for later use. Keyword search and its indexing continue independently, including when the semantic model is unavailable. Unknown resource capacity keeps Automatic off.

Search across your connected accounts or narrow the scope to one mailbox. Choose **Has attachment** to find mail with files, or add `has:attachment` to your search. Follow replies in conversations, download attachments, star messages, and switch between folders. Recent folders and message bodies are saved in a bounded browser cache for faster reopening after session checks. See [saved mail and offline limits](persistent-local-cache.md).

## Agent connections (MCP)

Connect ChatGPT, Claude, Hermes Agent, or another MCP client to Dakia from **Workspace → Agent connections**. Ask your assistant to find mail across your accounts, summarize a conversation, or prepare a reply for you to review. You can give each connection permission to send or delete mail separately, and revoke access from Workspace.

[Set up an agent connection](mcp-connections.md).

## Write now, send later

Compose rich-text messages with attachments, reply, forward, and keep drafts. Choose a send time when a message should go later. Dakia must stay running and connected for scheduled sending.

![New message composer and send-later picker](images/compose.webp)

## Clean up mail

Archive, move, mark read, snooze, or remove messages in bulk. Snooze hides a message from Inbox until your chosen time; **Snoozed** shows when it will return and lets you bring it back sooner.

Unsubscribe from supported mailing lists. To block an address, open a message and choose **More actions → Block sender**. Future mail from that address moves to Trash across your mailboxes without notifications during sync. Older mail stays where it is unless you review and confirm cleanup. Manage blocks in **Workspace → Blocked senders**. Unblocking doesn't restore Trash, and restored messages stay restored.

## Desktop and mobile

Use the responsive app in a browser or install it as a PWA. Sign in on another device with the same Dakia login. Keyboard shortcuts and optional hints support everyday mail actions; Tab reaches controls, and arrow keys navigate inbox tabs and menus. Shortcut preferences are in Workspace.

<img src="images/reader-mobile.webp" alt="Mobile conversation reader in dark theme" width="320">

Workspace includes device notification status, enable/disable controls, and a local test alert. The test checks whether this device can display a notification; it does not verify server-to-device delivery. Disabling notifications removes this browser’s server subscription without changing other devices.

On supported browsers, **Workspace → Email links → Use Dakia for email links** offers browser registration. Installed apps also declare `mailto:` handling and a **Compose** shortcut. Email links prefill recipients, subject, and plain-text body in a draft; they never send automatically. Support and default-app selection depend on the browser and operating system.

Mobile browsers show a dismissible installation invitation after you have opened Dakia. The installation guide uses `@khmyznikov/pwa-install` for platform-specific steps. Dismissal pauses the invitation for 30 days on this browser, while Workspace always keeps installation available. Installing does not add offline sign-in or download a complete mailbox.

Optional push notifications require [host configuration](../workers/README.md) and browser permission. Personal mail and active attention items are eligible, subject to unread, block, and snooze rules. Notifications can display a message summary fetched by the signed-in browser; see [privacy](privacy.md).

## Separate logins and mailboxes

Invite others with single-use links. Each person gets separate mailbox connections, messages, search, drafts, and attachments. A unified inbox combines only that person's accounts. The owner's invitation controls don't give access to another person's mail through the app. The server operator still has access to host files and backups.

Workspace contains mailbox settings, reconnection, removal, image privacy, and translation settings. See [security](security.md) and [getting started](getting-started.md).

Screenshots use fictional mail. [Capture details](images/README.md).
