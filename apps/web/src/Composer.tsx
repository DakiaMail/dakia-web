import { useCallback, useEffect, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import type {
  Account,
  Address,
  Attachment,
  Draft,
  Submission,
} from "@dakia/api-types";
import { RichEditor } from "@dakia/mail-composer";
import { MailReader, sanitizeMail } from "@dakia/mail-renderer";
import { Button, DropdownMenu, DropdownMenuItem, Tooltip } from "@dakia/ui";
import { ChevronDown, Paperclip, Send, Trash2 } from "@dakia/ui/icons";
import { api, ApiFailure } from "./api";
import { Modal, ErrorNotice } from "./ui";
import { RecipientField } from "./RecipientField";
import { SendLater } from "./SendLaterDialog";
import { localDateTime, validSendTime } from "./sendLater";
export function splitQuoted(html: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const quote = doc.body.querySelector('[data-dakia-quote="true"]');
  const quoted = quote?.innerHTML || "";
  quote?.remove();
  return { html: doc.body.innerHTML, quote: quoted };
}
function plainText(html: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const node of doc.body.querySelectorAll("p,div,br,li,blockquote"))
    node.append(doc.createTextNode("\n"));
  return doc.body.textContent || "";
}
export function parseRecipients(value: string): Address[] {
  return value
    .split(/[,;\n]/)
    .map((v) => v.trim())
    .filter(Boolean)
    .map((email) => {
      if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email))
        throw new Error(`Check recipient: ${email}`);
      return { email, name: null };
    });
}
export function newDraft(account: string): Draft {
  return {
    id: crypto.randomUUID(),
    account_id: account,
    revision: 0,
    to: [],
    cc: [],
    bcc: [],
    subject: "",
    text: "",
    html: "",
    in_reply_to: null,
    references: [],
    attachments: [],
    saved_at: new Date().toISOString(),
  };
}
export function Composer({
  initial,
  accounts,
  quote,
  forwardAttachments,
  initialDue,
  onClose,
  onSubmitted,
}: {
  initial: Draft;
  accounts: Account[];
  quote?: string;
  forwardAttachments?: Attachment[];
  initialDue?: string;
  onClose: () => void;
  onSubmitted: (submission: Submission, scheduledForLater: boolean) => void;
}) {
  const [draft, setDraft] = useState(() => ({
    ...initial,
    html: splitQuoted(initial.html).html,
  }));
  const [quoted, setQuoted] = useState(
    () => quote || splitQuoted(initial.html).quote,
  );
  const quoteRef = useRef(quoted);
  quoteRef.current = quoted;
  const [editorVersion, setEditorVersion] = useState(0);
  const [fields, setFields] = useState({
    to: initial.to.map((a) => a.email).join(", "),
    cc: initial.cc.map((a) => a.email).join(", "),
    bcc: initial.bcc.map((a) => a.email).join(", "),
  });
  const [extras, setExtras] = useState(
    initial.cc.length + initial.bcc.length > 0,
  );
  const hasInitialContent = Boolean(initial.to.length || initial.cc.length || initial.bcc.length || initial.subject || initial.html || initial.text || initial.attachments.length || initial.in_reply_to || quote);
  const [recipientError, setRecipientError] = useState<{ field: "to" | "cc" | "bcc"; message: string }>();
  const [status, setStatus] = useState(
    initial.revision ? "Saved" : hasInitialContent ? "Unsaved changes" : "",
  );
  const [error, setError] = useState<unknown>();
  const [working, setWorking] = useState<"send" | "attach">();
  const busy = working !== undefined;
  const [due, setDue] = useState(() => {
    if (!initialDue) return "";
    const date = new Date(initialDue);
    return localDateTime(date);
  });
  const [conflict, setConflict] = useState(false);
  const current = useRef(draft);
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const revision = useRef(initial.revision);
  const version = useRef(initial.revision || !hasInitialContent ? 0 : 1);
  const saved = useRef(0);
  const flight = useRef<Promise<Draft> | null>(null);
  const mounted = useRef(true);
  const halted = useRef(false);
  const change = useCallback((patch: Partial<Draft>) => {
    current.current = { ...current.current, ...patch };
    setDraft(current.current);
    version.current++;
    setStatus("Unsaved changes");
  }, []);
  const save = useCallback(async (): Promise<Draft> => {
    if (halted.current)
      throw new Error("Resolve the draft conflict before saving.");
    if (flight.current) {
      await flight.current;
      return save();
    }
    if (saved.current === version.current && revision.current > 0)
      return current.current;
    const v = version.current;
    const recipients: Pick<Draft, "to" | "cc" | "bcc"> = { to: [], cc: [], bcc: [] };
    let field: keyof typeof recipients = "to";
    try {
      for (field of ["to", "cc", "bcc"] as const) recipients[field] = parseRecipients(fieldsRef.current[field]);
    } catch (e) {
      setRecipientError({ field, message: e instanceof Error ? e.message : "Check this address" });
      setStatus("Not saved");
      throw e;
    }
    const fullHtml =
      current.current.html +
      (quoteRef.current
        ? `<blockquote data-dakia-quote="true">${sanitizeMail(quoteRef.current)}</blockquote>`
        : "");
    const payload = {
      ...current.current,
      html: fullHtml,
      text: plainText(fullHtml),
      revision: revision.current,
      ...recipients,
    };
    setStatus("Saving…");
    const pending = api.saveDraft(payload);
    flight.current = pending;
    try {
      const result = await pending;
      revision.current = result.revision;
      saved.current = v;
      current.current = {
        ...current.current,
        revision: result.revision,
        saved_at: result.saved_at,
        to: payload.to,
        cc: payload.cc,
        bcc: payload.bcc,
      };
      if (mounted.current) {
        setDraft(current.current);
        setStatus(v === version.current ? "Saved" : "Unsaved changes");
        setError(undefined);
      }
      return current.current;
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 409) {
        halted.current = true;
        if (mounted.current) setConflict(true);
      }
      if (mounted.current) {
        setError(e);
        setStatus("Not saved");
      }
      throw e;
    } finally {
      flight.current = null;
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (status !== "Unsaved changes" || conflict) return;
    const t = setTimeout(() => void save().catch(() => {}), 800);
    return () => clearTimeout(t);
  }, [draft, fields, status, conflict, save]);
  useEffect(() => {
    const unload = (e: BeforeUnloadEvent) => {
      if (saved.current !== version.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, []);
  async function send() {
    let recipientCount = 0;
    for (const field of ["to", "cc", "bcc"] as const) {
      try { recipientCount += parseRecipients(fields[field]).length; }
      catch (e) {
        setRecipientError({ field, message: e instanceof Error ? e.message : "Check this address" });
        document.getElementById(`compose-${field}`)?.focus();
        return;
      }
    }
    if (!recipientCount) {
      setRecipientError({ field: "to", message: "Add at least one recipient." });
      document.getElementById("compose-to")?.focus();
      return;
    }
    setWorking("send");
    setError(undefined);
    try {
      let snapshot = await save();
      while (saved.current !== version.current) snapshot = await save();

      if (due && !validSendTime(due))
        throw new Error("Choose a future send time.");
      // Preserve one operation ID across an uncertain HTTP retry for this exact draft revision.
      const operationKey = `${snapshot.id}:${snapshot.revision}:${due}`;
      if (sendKey.current?.key !== operationKey)
        sendKey.current = { key: operationKey, id: crypto.randomUUID() };
      const result = await api.submit(snapshot.account_id, {
        operation_id: sendKey.current.id,
        draft_id: snapshot.id,
        expected_revision: snapshot.revision,
        due_at: due ? new Date(due).toISOString() : null,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      onSubmitted(result, Boolean(due));
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setWorking(undefined);
    }
  }
  const sendKey = useRef<{ key: string; id: string } | undefined>(undefined);
  async function close() {
    if (busy) return false;
    try {
      if (saved.current !== version.current) await save();
      onClose();
      return true;
    } catch { return false; }
  }
  async function attach(files: File[]) {
    if (busy || !files.length) return;
    setWorking("attach");
    setError(undefined);
    try {
      let total = current.current.attachments.reduce(
        (n, a) => n + a.size_bytes,
        0,
      );
      for (const file of files) {
        total += file.size;
        if (total > 20 * 1024 * 1024)
          throw new Error("Attachments exceed 20 MiB.");
        const a = await api.upload(current.current.account_id, file);
        change({ attachments: [...current.current.attachments, a] });
      }
    } catch (e) {
      setError(e);
    } finally {
      setWorking(undefined);
    }
  }
  const senders = accounts.filter(account => account.state === "ready");
  const sender = senders.find(account => account.id === draft.account_id);
  const aliasQueries = useQueries({ queries: senders.map(account => ({
    queryKey: ["mailbox-settings", account.id],
    queryFn: () => api.mailboxSettings(account.id),
    enabled: account.provider === "imap",
    retry: false,
  })) });
  const aliasSettings = aliasQueries[senders.findIndex(account => account.id === draft.account_id)]?.data;
  const aliasUnavailable = Boolean(draft.from_alias && aliasSettings && !aliasSettings.send_as?.includes(draft.from_alias));
  const canSwitchAccount = !flight.current && !draft.attachments.length;
  const senderOptions = senders.flatMap((account, index) => {
    const aliases = account.provider === "imap" ? aliasQueries[index]?.data?.send_as ?? [] : [];
    return [
      { account, alias: undefined, label: `${account.display_name} <${account.email}>` },
      ...aliases.map(alias => ({ account, alias, label: alias })),
    ];
  });
  const hasOtherIdentity = senderOptions.some(({ account, alias }) =>
    account.id === draft.account_id && alias !== draft.from_alias,
  );
  const senderLocked = busy || conflict || (!canSwitchAccount && !hasOtherIdentity);
  const senderLabel = draft.from_alias || (sender ? `${sender.display_name} <${sender.email}>` : "Choose account");
  return (
    <Modal
      title={initial.in_reply_to ? "Reply" : "New message"}
      initialFocus={initial.to.length ? '[aria-label="Message"]' : '[aria-label="To"]'}
      onClose={close}
      wide
      className="compose-dialog"
      onDragOverCapture={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = busy ? "none" : "copy";
      }}
      onDropCapture={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        // Keep the rich editor from inserting files and snapshot them before awaiting uploads.
        event.stopPropagation();
        void attach(Array.from(event.dataTransfer.files));
      }}
    >
      <div className="compose">
        <ErrorNotice error={aliasUnavailable ? "This sender address is no longer available. Choose another From address." : error} />
        {conflict && (
          <div className="conflict">
            <p>
              This draft changed in another tab. Your version is still here.
            </p>
            <Tooltip label="Save my version as a new draft"><button
              onClick={() => {
                const copy = {
                  ...current.current,
                  id: crypto.randomUUID(),
                  revision: 0,
                };
                revision.current = 0;
                halted.current = false;
                setConflict(false);
                change(copy);
              }}
            >
              Save my version as a new draft
            </button></Tooltip>
            <Tooltip label="Load server version"><button
              onClick={async () => {
                try {
                  const latest = await api.draft(draft.account_id, draft.id);
                  revision.current = latest.revision;
                  halted.current = false;
                  setConflict(false);
                  current.current = latest;
                  const parts = splitQuoted(latest.html);
                  current.current = { ...latest, html: parts.html };
                  setDraft(current.current);
                  setQuoted(parts.quote);
                  setEditorVersion((v) => v + 1);
                  setFields({
                    to: latest.to.map((a) => a.email).join(", "),
                    cc: latest.cc.map((a) => a.email).join(", "),
                    bcc: latest.bcc.map((a) => a.email).join(", "),
                  });
                  version.current = 0;
                  saved.current = 0;
                  setStatus("Saved");
                } catch (e) {
                  setError(e);
                }
              }}
            >
              Load server version
            </button></Tooltip>
          </div>
        )}
        <div className="compose-field">
          <span className="field-name">From</span>
          <DropdownMenu label="Send from" disabled={senderLocked} withinPortal={false}
            trigger={<button type="button" className="sender-picker" disabled={senderLocked} aria-label={sender ? `Send from ${draft.from_alias || sender.email}` : "Send from"}>
              <span>{senderLabel}</span><ChevronDown size={14} />
            </button>}>
            {senderOptions.map(({ account, alias, label }) => <DropdownMenuItem key={`${account.id}:${alias || ""}`} label={label}
              checked={account.id === draft.account_id && alias === draft.from_alias}
              disabled={!canSwitchAccount && account.id !== draft.account_id}
              onClick={() => {
                if (account.id === draft.account_id) {
                  if (alias !== draft.from_alias) change({ from_alias: alias });
                  return;
                }
                if (flight.current) return;
                revision.current = 0;
                saved.current = 0;
                change({ account_id: account.id, from_alias: alias, id: crypto.randomUUID(), revision: 0 });
              }} />)}
          </DropdownMenu>
        </div>
        {(
          ["to", ...(extras ? ["cc", "bcc"] : [])] as ("to" | "cc" | "bcc")[]
        ).map((name) => (
          <label className="compose-field" key={name}>
            <span className="field-name">{name === "to" ? "To" : name === "cc" ? "Cc" : "Bcc"}</span>
            <RecipientField
              account={draft.account_id}
              label={name === "to" ? "To" : name === "cc" ? "Cc" : "Bcc"}
              error={recipientError?.field === name ? recipientError.message : undefined}
              value={fields[name]}
              disabled={busy}
              onChange={(value) => {
                setRecipientError(undefined);
                setFields({ ...fields, [name]: value });
                version.current++;
                setStatus("Unsaved changes");
              }}
            />
            {name === "to" && !extras && (
              <Tooltip label="Cc / Bcc"><button onClick={event => {
                const composer = event.currentTarget.closest(".compose");
                setExtras(true);
                requestAnimationFrame(() => composer?.querySelector<HTMLInputElement>('[aria-label="Cc"]')?.focus());
              }}>Cc / Bcc</button></Tooltip>
            )}
          </label>
        ))}
        <label className="compose-field subject-field">
          <span className="field-name">Subject</span>
          <input
            aria-label="Subject"
            value={draft.subject}
            disabled={busy}
            onChange={(e) => change({ subject: e.target.value })}
          />
        </label>
        <div inert={busy || conflict}>
          <RichEditor
            key={`${draft.id}:${editorVersion}`}
            initialHtml={draft.html}
            onChange={(html, text) => change({ html, text })}
          />
        </div>
        {quoted && (
          <details className="quote">
            <summary>Quoted message</summary>
            <MailReader html={quoted} text="" title="Quoted message" />
          </details>
        )}
        {forwardAttachments?.length ? (
          <fieldset className="forward-attachments">
            <legend>Forward attachments</legend>
            {forwardAttachments.map((a) => (
              <label key={a.id}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={draft.attachments.some((x) => x.id === a.id)}
                  onChange={(e) =>
                    change({
                      attachments: e.target.checked
                        ? [...current.current.attachments, a]
                        : current.current.attachments.filter(
                            (x) => x.id !== a.id,
                          ),
                    })
                  }
                />
                {a.filename}
              </label>
            ))}
          </fieldset>
        ) : null}
        <div className="attachments">
          {draft.attachments.map((a) => (
            <span className="attachment" key={a.id}>
              {a.filename}
              <Tooltip label={`Remove ${a.filename}`}><button
                aria-label={`Remove ${a.filename}`}
                disabled={busy}
                onClick={() =>
                  change({
                    attachments: current.current.attachments.filter(
                      (x) => x.id !== a.id,
                    ),
                  })
                }
              >
                <Trash2 size={14} />
              </button></Tooltip>
            </span>
          ))}
        </div>
        <footer>
          <Button title={due ? "Schedule send" : "Send"}
            variant="primary" leftSection={<Send size={14} />}
            disabled={busy || conflict || aliasUnavailable}
            onClick={() => void send()}
          >
            {working === "send" ? due ? "Scheduling…" : "Sending…" : due ? "Schedule send" : "Send"}
          </Button>
          <Tooltip label="Attach files"><label className="file-button">
            <Paperclip size={18} />
            <span className="sr-only">Attach files</span>
            <input
              aria-label="Attach files"
              type="file"
              multiple
              disabled={busy}
              onChange={(e) => {
                void attach(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </label></Tooltip>
          <SendLater value={due} disabled={busy || conflict} onChange={setDue} />
          <span role="status" className="save-status">
            {working === "attach" ? "Attaching files…" : status === "Saved" ? "Draft saved" : status}
          </span>
          {status === "Not saved" && !recipientError && !conflict && (
            <Tooltip label="Retry save"><button onClick={() => void save().catch(() => {})}>
              Retry save
            </button></Tooltip>
          )}
        </footer>
      </div>
    </Modal>
  );
}
