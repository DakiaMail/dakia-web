import { localMailCache } from "./localMailCache";
import { optimisticClassification, type MailFilter } from "./classification";
import type { IndexingStatus } from "@dakia/api-types";
import { localTransport } from "./localTransport";
import type {
  Account,
  ApiError,
  Attachment,
  Change,
  ConnectAccount,
  DiscoveryResult,
  Draft,
  Message,
  MessageContent,
  ConversationPage,
  MailboxSettings,
  RemoteImageRequest,
  Operation,
  SearchPage,
  Session,
  Submission,
  SubmitRequest,
} from "@dakia/api-types";

export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
let csrf = "";
export async function request<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.method && init.method !== "GET") headers.set("X-CSRF-Token", csrf);
  if (typeof init.body === "string")
    headers.set("Content-Type", "application/json");
  // A provider continuation may already have performed a remote search.
  // Keep retry under the search UI's explicit control.
  const continuation = path.startsWith("/search?") && new URLSearchParams(path.slice(8)).has("continuation");
  const read = (!init.method || init.method === "GET") && !continuation;
  let response!: Response;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) {
      await new Promise(resolve => setTimeout(resolve, 300));
      init.signal?.throwIfAborted();
    }
    try {
      response = await fetch(`/api${path}`, {
        ...init,
        headers,
        credentials: "same-origin",
        cache: "no-store",
      });
    } catch (error) {
      // Cancellation is intentional, and must not become a connection warning.
      if (init.signal?.aborted || (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError")) throw error;
      // Preserve network errors so lost acknowledgements use read-only recovery.
      if (read && attempt === 0) continue;
      throw new TypeError("Couldn’t connect to Dakia. Please try again.");
    }
    // Retry reads once after a transient gateway failure. Never replay writes:
    // their acknowledgement may have been lost after the action was applied.
    if (read && attempt === 0 && [502, 503, 504, 520, 521, 522, 523, 524].includes(response.status)) {
      await response.body?.cancel();
      continue;
    }
    break;
  }
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new CustomEvent("dakia-auth-expired", { detail: path }));
    const error = (await response.json().catch(() => ({
      code: "http_error",
      message: response.status >= 500
        ? "Dakia is temporarily unavailable. Please try again."
        : "Dakia couldn’t complete this request. Please try again.",
    }))) as ApiError;
    throw new ApiFailure(response.status, error.code, error.message);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
export const key = (value: string) => encodeURIComponent(value);
export const accountPath = (id: string) => `/accounts/${key(id)}`;
export type SenderMailPage = { rows: Message[]; count: number; cutoff: string; after: string | null };
export type SnoozedThread = { thread_id: string; until: string; message_count: number };
export type ThreadSummary = number | { count: number; key: string };
export const api = {
  threadCounts: (account: string, ids: string[], signal?: AbortSignal) =>
    request<Record<string, ThreadSummary>>(`${accountPath(account)}/thread-counts?${new URLSearchParams({ messages: ids.join(","), grouped: "true" })}`, { signal }),
  mailboxCounts: (account: string, signal?: AbortSignal) => request<{ starred: number; attention: number }>(`${accountPath(account)}/mailbox-counts`, { signal }),
  snoozes: (account: string, signal?: AbortSignal) => request<SnoozedThread[]>(`${accountPath(account)}/snoozes`, { signal }),
  senderMail: (message: Message, signal?: AbortSignal, cutoff?: string, after?: string) =>
    request<SenderMailPage>(`${accountPath(message.account_id)}/messages/${key(message.id)}/sender-mail?${new URLSearchParams({ ...(cutoff ? { cutoff } : {}), ...(after ? { after } : {}) })}`, { signal }),
  senderCleanupMail: (account: string, sender: string, cutoff: string, signal: AbortSignal, after?: string) =>
    request<SenderMailPage>(`${accountPath(account)}/sender-mail?${new URLSearchParams({ sender, cutoff, ...(after ? { after } : {}) })}`, { signal }),
  session: async () => {
    const s = await request<Session>("/session");
    csrf = s.csrf_token;
    return s;
  },
  logout: async () => {
    await request("/logout", { method: "POST" });
    csrf = "";
  },
  localAccess: () => request<{ can_invite: boolean }>("/local-access"),
  invitations: () => request<{ id: string; expires_at: number }[]>("/invitations"),
  createInvitation: () => request<{ id: string; expires_at: number; url: string }>("/invitations", { method: "POST" }),
  revokeInvitation: (id: string) => request<void>(`/invitations/${key(id)}`, { method: "DELETE" }),
  accounts: () => request<Account[]>("/accounts"),
  indexingStatus: (id: string, signal?: AbortSignal) => request<IndexingStatus>(`${accountPath(id)}/indexing`, { signal }),
  syncActive: (id: string, signal?: AbortSignal) => request<boolean>(`${accountPath(id)}/sync-active`, { signal }),
  discover: (email: string, signal?: AbortSignal) => request<DiscoveryResult | null>("/accounts/discover", { method: "POST", body: JSON.stringify({ email }), signal }),
  removeAccount: (id: string, confirmEmail: string) => request<void>(accountPath(id), { method: "DELETE", body: JSON.stringify({ confirm_email: confirmEmail }) }),
  loadImage: (message: Message, payload: RemoteImageRequest, signal?: AbortSignal) => request<string>(`${accountPath(message.account_id)}/messages/${key(message.id)}/image`, { method: "POST", body: JSON.stringify(payload), signal }),
  mailboxSettings: (id: string) => request<MailboxSettings>(`${accountPath(id)}/settings`),
  configureMailbox: (id: string, settings: MailboxSettings) => request<MailboxSettings>(`${accountPath(id)}/settings`, { method: "PUT", body: JSON.stringify(settings) }),
  connect: (account: ConnectAccount) =>
    request<Account>("/accounts", {
      method: "POST",
      body: JSON.stringify(account),
    }),
  probe: (id: string) =>
    request<Account>(`${accountPath(id)}/probe`, { method: "POST" }),
  reconnect: (id: string, account: ConnectAccount) =>
    request<Account>(accountPath(id), {
      method: "PUT",
      body: JSON.stringify(account),
    }),
  messages: (id: string, folder: string, continuation?: string | null, signal?: AbortSignal) =>
    request<SearchPage>(
      `${accountPath(id)}/messages?${new URLSearchParams({ folder, ...(continuation ? { continuation } : {}) })}`,
      { signal },
    ),
  search: (
    q: string,
    ids: string[],
    continuation?: string | null,
    category?: string,
    signal?: AbortSignal,
    excludeTrash = false,
    refresh = false,
    cacheFirst = false,
    classification: MailFilter = {},
  ) =>
    request<SearchPage>(
      `/search?${new URLSearchParams({ q, accounts: ids.join(","), ...(continuation ? { continuation } : {}), ...(category ? { category } : {}), ...(excludeTrash ? { exclude_trash: "true" } : {}), ...(refresh ? { refresh: "true" } : {}), ...(cacheFirst ? { cache_first: "true" } : {}), ...(classification.conversations ? { conversations: "true" } : {}), ...(classification.inbox_kind ? { inbox_kind: classification.inbox_kind } : {}), ...(classification.email_type ? { email_type: classification.email_type } : {}), ...(classification.transactions ? { transactions: "true" } : {}), ...(classification.attention ? { attention: "true" } : {}) })}`,
      { signal },
    ).then(page => localMailCache.projectVerified(page)),
  content: (m: Message) =>
    request<MessageContent>(
      `${accountPath(m.account_id)}/messages/${key(m.id)}`,
    ),
  contentById: (account: string, id: string, signal?: AbortSignal, prefetch = false) =>
    request<MessageContent>(`${accountPath(account)}/messages/${key(id)}?prefetch=${prefetch}`, { signal }),
  conversation: (m: Message, continuation?: string | null, signal?: AbortSignal, mode?: "snapshot" | "refresh") => {
    const params = new URLSearchParams();
    if (continuation) params.set("continuation", continuation);
    if (mode) params.set(mode, "true");
    return request<ConversationPage>(`${accountPath(m.account_id)}/messages/${key(m.id)}/conversation${params.size ? `?${params}` : ""}`, { signal });
  },
  operate: (op: Operation) =>
    request<Operation>(`${accountPath(op.account_id)}/operations`, {
      method: "POST",
      body: JSON.stringify(op),
    }),
  operationStatus: (op: Operation) =>
    request<Operation>(`${accountPath(op.account_id)}/operations/${key(op.id)}`),
  draft: (account: string, id: string) =>
    request<Draft>(`${accountPath(account)}/drafts/${key(id)}`),
  saveDraft: (d: Draft) =>
    request<Draft>(`${accountPath(d.account_id)}/drafts/${key(d.id)}`, {
      method: "PUT",
      body: JSON.stringify(d),
    }),
  submit: (account: string, payload: SubmitRequest) =>
    request<Submission>(`${accountPath(account)}/submissions`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  submission: (s: Submission) =>
    request<Submission>(
      `${accountPath(s.account_id)}/submissions/${key(s.id)}`,
    ),
  cancelSubmission: (s: Submission) =>
    request<Submission>(
      `${accountPath(s.account_id)}/submissions/${key(s.id)}/cancel`,
      { method: "POST" },
    ),
  upload: (account: string, file: File) =>
    request<Attachment>(`${accountPath(account)}/attachments`, {
      method: "POST",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "x-filename": file.name,
      },
      body: file,
    }),
  download: (account: string, id: string) =>
    localTransport ? localTransport.download(account, id) : `/api${accountPath(account)}/attachments/${key(id)}`,
};
export function optimistic(message: Message, change: Change): Message {
  switch (change.kind) {
    case "read":
      return { ...message, unread: !change.value };
    case "star":
      return { ...message, starred: change.value };
    case "inbox_kind":
    case "detected_type":
    case "attention":
      return optimisticClassification(message, change);
    case "category":
      return { ...message, category: change.value, category_status: "ready" };
    case "archive":
      return {
        ...message,
        folder_ids: message.folder_ids.filter(
          (f) => f.toUpperCase() !== "INBOX" && f !== "\\Inbox",
        ),
      };
    case "trash":
      return { ...message, folder_ids: ["Trash"] };
    case "spam":
      // Do not invent a provider destination while the operation is pending.
      return { ...message, folder_ids: message.folder_ids.filter(f => f.toUpperCase() !== "INBOX" && f !== "\\Inbox") };
    case "move":
      return { ...message, folder_ids: [change.folder_id] };
    default:
      return message;
  }
}
export function actionLabel(change: Change): string {
  switch (change.kind) {
    case "read": return change.value ? "Mark as read" : "Mark as unread";
    case "star": return change.value ? "Star" : "Unstar";
    case "archive": return "Archive";
    case "trash": return "Move to trash";
    case "spam": return "Mark as spam";
    case "move": return "Move";
    case "category": return "Change category";
    case "snooze": return "Snooze";
    case "inbox_kind": return "Change inbox classification";
    case "detected_type": return "Change detected type";
    case "attention": return "Change attention";
  }
}
// Serialize each target's mutations. An older failure never restores stale state over a newer intent.
export class OperationQueue {
  private journalKey = "";
  private owner = "";
  constructor(private readonly applied?: (operation: Operation, owner: string) => Promise<boolean>) {}
  private permits = 6;
  private waiting: (() => void)[] = [];
  private async acquire() {
    if (this.permits) { this.permits--; return; }
    await new Promise<void>(resolve => this.waiting.push(resolve));
  }
  private release() { const next = this.waiting.shift(); if (next) next(); else this.permits++; }
  private journal = new Map<string, Operation>();
  private journalBatch?: { changes: Map<string, Operation | null>; done: Promise<void> };
  private journalEpoch = 0;
  private chains = new Map<string, Promise<void>>();
  private revisions = new Map<string, number>();
  private latest = new Map<string, string>();
  restore(user: string): Operation[] {
    this.journalBatch = undefined;
    this.journalEpoch++;
    this.chains.clear(); this.revisions.clear(); this.latest.clear();
    this.journalKey = `dakia-pending-operations:${user}`;
    this.owner = user;
    this.journal = this.readJournal(this.journalKey);
    return [...this.journal.values()];
  }
  private readJournal(key: string): Map<string, Operation> {
    try {
      const saved: Operation[] = JSON.parse(localStorage.getItem(key) || sessionStorage.getItem(key) || "[]");
      return new Map(saved.filter(op => op && typeof op.id === "string" && typeof op.account_id === "string" && typeof op.target_id === "string" && op.change).map(op => [op.id, op]));
    } catch { return new Map(); }
  }
  private remember(op: Operation, remove = false): Promise<void> {
    if (remove) this.journal.delete(op.id);
    else this.journal.set(op.id, op);
    const key = this.journalKey;
    if (!key) return Promise.resolve();
    // Batch synchronous bulk submissions. Merge only this tab's changes under
    // the owner's cross-tab lock, never write back a stale copy of the journal.
    if (!this.journalBatch) {
      const changes = new Map<string, Operation | null>();
      const flush = () => {
        const saved = this.readJournal(key);
        for (const [id, value] of changes) {
          if (value) saved.set(id, value);
          else saved.delete(id);
        }
        localStorage.setItem(key, JSON.stringify([...saved.values()]));
        sessionStorage.removeItem(key);
      };
      const done = Promise.resolve().then(async () => {
        if (this.journalBatch?.changes === changes) this.journalBatch = undefined;
        if (navigator.locks) await navigator.locks.request(key, flush);
        else flush();
      }).catch(() => { /* Storage denial must not prevent mail actions. */ });
      this.journalBatch = { changes, done };
    }
    this.journalBatch.changes.set(op.id, remove ? null : op);
    return this.journalBatch.done;
  }

  async resume(op: Operation): Promise<void> {
    // Read-only recovery. Never POST/replay after a lost acknowledgement.
    await this.outcome(op, op, undefined, this.journalEpoch);
  }
  private async outcome(op: Operation, initial: Operation, subject: string | undefined, epoch: number) {
    let result = initial, failures = 0;
    while (result.status === "pending") {
      await new Promise(resolve => setTimeout(resolve, Math.min(15000, 1000 * 2 ** failures)));
      if (epoch !== this.journalEpoch) return;
      try {
        result = await api.operationStatus(op);
        if (epoch !== this.journalEpoch) return;
        failures = 0;
      } catch (error) {
        if (epoch !== this.journalEpoch) return;
        if (error instanceof ApiFailure && error.status === 404) {
          await this.remember(op, true);
          throw new Error(`${actionLabel(op.change)} outcome is unknown. Refresh mail and check its current state before trying again.`);
        }
        // Network/poll failures are not provider rejections. Retain optimistic
        // intent and its journal, then retry only this read with capped backoff.
        failures = Math.min(failures + 1, 4);
      }
    }
    if (epoch !== this.journalEpoch) return;
    // Keep the durable intent until confirmed changes are reflected in saved
    // mail too. A failed list refresh must not resurrect a completed archive.
    const saved = result.status !== "applied" || !this.applied || await this.applied({ ...op, revision: result.revision, status: result.status }, this.owner);
    if (epoch !== this.journalEpoch) return;
    if (saved) {
      // An explicit, confirmed Inbox restore supersedes retained older archive
      // masks even if browser storage was unavailable when those completed.
      if (result.status === "applied" && op.change.kind === "move" && op.change.folder_id.toUpperCase() === "INBOX") {
        for (const prior of this.journal.values()) if (prior.account_id === op.account_id && prior.target_id === op.target_id && prior.change.kind === "archive" && prior.expected_revision < result.revision) this.remember(prior, true);
      }
      await this.remember(op, true);
    }
    if (epoch !== this.journalEpoch) return;
    this.revisions.set(`${op.account_id}/${op.target_id}`, result.revision);
    if (result.status === "unconfirmed") {
      throw new Error(`${actionLabel(op.change)} may have completed${subject ? ` for “${subject}”` : ""}. Check the message in your mailbox before trying again.`);
    }
    if (result.status === "failed") {
      throw new Error(`${actionLabel(op.change)} could not be verified for ${subject ? `“${subject}”` : "a pending message"}. ${op.change.kind === "spam"
        ? "Refresh and check Junk before trying again."
        : "Refresh mail and check its current state before trying again."}`);
    }
  }
  enqueue(
    message: Message,
    change: Change,
    update: (id: string, value: Message) => void,
    invalidate: () => void,
  ): Promise<void> {
    const target = `${message.account_id}/${message.id}`;
    const epoch = this.journalEpoch;
    const id = crypto.randomUUID();
    this.latest.set(target, id);
    update(target, optimistic(message, change));
    const run = (this.chains.get(target) || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (epoch !== this.journalEpoch) return;
        const op: Operation = {
          id,
          account_id: message.account_id,
          target_id: message.id,
          expected_revision: Math.max(
            message.revision,
            this.revisions.get(target) || 0,
          ),
          change,
          status: "pending",
          revision: 0,
        };
        await this.remember(op);
        let result: Operation;
        await this.acquire();
        try {
          if (epoch !== this.journalEpoch) return;
          result = await api.operate(op);
        }
        catch (error) {
          if (epoch !== this.journalEpoch) return;
          // A known 4xx rejection was not queued. Network/5xx outcomes may
          // have been accepted, so retain the ID for read-only recovery.
          if (error instanceof ApiFailure && error.status >= 400 && error.status < 500) {
            await this.remember(op, true);
            throw error;
          }
          // The server may have accepted it. Recover the exact operation ID
          // in the background while leaving the optimistic row state intact.
          result = op;
        }
        finally { this.release(); }
        // Acceptance only queues provider work. Keep the optimistic state and
        // serialize subsequent target actions until the durable outcome is known.
        await this.outcome(op, result, message.subject?.slice(0, 120) || "(no subject)", epoch);
      })
      .finally(() => {
        if (epoch === this.journalEpoch && this.latest.get(target) === id) {
          this.chains.delete(target);
          invalidate();
        }
      });
    this.chains.set(target, run);
    return run;
  }
}
