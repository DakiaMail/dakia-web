import { useContext, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import type { Account, Draft, Message } from "@dakia/api-types";
import { Button, Toast, Tooltip } from "@dakia/ui";
import { MailMinus } from "@dakia/ui/icons";
import { api, accountPath, ApiFailure, key, request } from "./api";
import { SenderCleanup } from "./SenderCleanup";

import { CompactDialog, Modal, ToastStack } from "./ui";

export type UnsubscribeAction =
  | { kind: "web" | "one_click"; url: string }
  | { kind: "mailto"; to: string; subject: string; body: string };
// Defense in depth: never turn an unexpected API response into an active link.
export function validAction(value: unknown): value is UnsubscribeAction {
  if (!value || typeof value !== "object") return false;
  const a = value as UnsubscribeAction;
  if (a.kind === "web" || a.kind === "one_click") {
    try {
      const u = new URL(a.url);
      return ["https:", ...(a.kind === "web" ? ["http:"] : [])].includes(u.protocol)
        && !u.username && !u.password && !u.port && u.hostname.includes(".")
        && !/^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(u.hostname)
        && !/\.(local|localhost|internal|test|invalid)$/.test(u.hostname);
    } catch { return false; }
  }
  return a.kind === "mailto" && typeof a.to === "string" && /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(a.to)
    && typeof a.subject === "string" && !/[\r\n\0]/.test(a.subject) && typeof a.body === "string" && !a.body.includes("\0");
}
type Info = UnsubscribeAction & { attempt_status?: string | null };
function outcomeError(status: string) {
  if (status === "not_sent") return "The unsubscribe request wasn’t sent.";
  if (status === "request_rejected" || status === "request_not_confirmed") return "The one-click unsubscribe request wasn’t confirmed. No further request will be sent.";
  return "Unsubscribe status is unavailable. No further request will be sent.";
}
export function Unsubscribe({ message, account, onCleanup, lazy = false }: { message: Message; account?: Account; onDraft?: (draft: Draft) => void; lazy?: boolean; onCleanup?: (rows: Message[]) => void }) {
  const path = `${accountPath(message.account_id)}/messages/${key(message.id)}/unsubscribe`;
  const info = useQuery({ queryKey: ["unsubscribe", message.account_id, message.id], queryFn: ({ signal }) => request<Info | null>(path, { signal }), staleTime: 0, retry: false, enabled: !lazy });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const toastStack = useContext(ToastStack);

  const [attempted, setAttempted] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const fallbackTrigger = useRef<HTMLButtonElement>(null);
  const sending = useRef(false);
  const action = validAction(info.data) ? info.data : null;
  const status = info.data?.attempt_status;
  const success = done || status === "request_accepted";
  const cached = useQuery({ queryKey: ["sender-mail", message.account_id, message.id], queryFn: ({ signal }) => api.senderMail(message, signal), enabled: !!account && open && success, retry: false, staleTime: 0, refetchOnWindowFocus: false });
  const failure = busy ? "" : error || (status && status !== "request_accepted" ? outcomeError(status) : "");
  if (!action && !lazy) return null;
  const fallback = !success && action?.kind === "one_click" && !!failure ? action.url : null;
  const close = () => { if (busy) return false; setOpen(false); };
  const showSuccess = () => { setDone(true); setError(""); setNotice(crypto.randomUUID()); };
  const showFailure = (message: string) => { setError(message); setNotice(crypto.randomUUID()); };
  const reviewFailure = () => { setNotice(undefined); setOpen(true); };
  const confirm = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const current = validAction(info.data) ? info.data : (await info.refetch()).data;
      const action = validAction(current) ? current : null;
      const status = current?.attempt_status;
      if (!action) { showFailure("Unsubscribe isn’t available for this email."); return; }
      if (done || status === "request_accepted") { showSuccess(); return; }
      if (attempted || (status && status !== "attempted")) { reviewFailure(); return; }
      // Web unsubscribe pages remain explicit links, opened only by a click.
      if (action.kind === "web") return;
      setAttempted(true);
      const expected = action.kind === "mailto" ? { kind: action.kind, to: action.to, subject: action.subject, body: action.body } : { kind: action.kind, url: action.url };
      const response = !status ? await request<{ queued: boolean } | undefined>(path, { method: "POST", body: JSON.stringify({ expected_action: expected }) }) : { queued: true };
      if (!response?.queued) { showSuccess(); return; }
      let recovered = await info.refetch();
      for (let reads = 0; reads < 30 && recovered.data?.attempt_status === "attempted"; reads++) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        recovered = await info.refetch();
      }
      if (recovered.data?.attempt_status === "request_accepted") showSuccess();
      else showFailure(outcomeError(recovered.data?.attempt_status || "result_unknown"));
    } catch (error) {
      // Lost browser acknowledgements are reconciled by GET, never a second POST.
      let recovered = await info.refetch();
      // A disconnected browser can arrive before the bounded server request
      // finishes. Wait briefly for its durable outcome using reads only.
      for (let reads = 0; reads < 20 && recovered.data?.attempt_status === "attempted" && !(error instanceof ApiFailure); reads++) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        recovered = await info.refetch();
      }
      if (recovered.data?.attempt_status === "request_accepted") showSuccess();
      else showFailure(outcomeError(recovered.data?.attempt_status || (error instanceof ApiFailure && error.code === "unsubscribe_request_rejected" ? "request_rejected" : "result_unknown")));
    } finally { sending.current = false; setBusy(false); }
  };
  const toast = <Toast tone={error ? "error" : "success"} announcementKey={notice} autoClose={!error && !account}
    actions={!error && account && <Button variant="tertiary" onClick={() => { setNotice(undefined); setOpen(true); }}>Review sender mail</Button>}
    dismiss={notice ? { label: "Dismiss unsubscribe notification", onClick: () => { trigger.current?.focus(); setNotice(undefined); } } : undefined}>
    {notice ? error || "Unsubscribe request sent" : undefined}
  </Toast>;
  return <div className="unsubscribe">
    {action?.kind === "web" ? <a className={lazy ? undefined : "unsubscribe-trigger"} href={action.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{!lazy && <MailMinus size={15} aria-hidden="true" />}Unsubscribe <span className="unsubscribe-domain">{new URL(action.url).hostname}</span></a> : <Tooltip label="Unsubscribe"><button ref={trigger} className="unsubscribe-trigger" aria-disabled={busy || undefined} onClick={() => void confirm()}><MailMinus size={15} aria-hidden="true" />Unsubscribe</button></Tooltip>}
    {toastStack ? createPortal(toast, toastStack) : toast}
    {fallback && !open && <button ref={fallbackTrigger} onClick={reviewFailure}>Review unsubscribe page</button>}
    {open && (success ? account && <CompactDialog title="Review sender mail" closeLabel="Done" onClose={close} restoreFocus={() => trigger.current}>
      <div className="unsubscribe-content unsubscribe-cleanup">
        <SenderCleanup message={message} account={account} cached={cached.data} cacheFailed={cached.isError} onClose={rows => { close(); onCleanup?.(rows); }} />
      </div>
    </CompactDialog> : <Modal title="Unsubscribe request" onClose={close} restoreFocus={() => fallbackTrigger.current || trigger.current}>
      <div className="unsubscribe-content">
        <p role="alert">{failure}</p>
        {fallback && <p>The request may already have been processed. You can open the sender-provided unsubscribe page to check or finish unsubscribing. Opening it may change your subscription. Dakia cannot verify the result.</p>}
        <div className="form-actions">
          {fallback && <a className="button" href={fallback} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Open unsubscribe page <span>{new URL(fallback).hostname}</span></a>}
          <Tooltip label="Close"><button onClick={close}>Close</button></Tooltip>
        </div>
      </div>
    </Modal>)}
  </div>;
}
