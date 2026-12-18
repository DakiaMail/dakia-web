import { Tooltip } from "@dakia/ui";
import { selectionSummaries } from "./useThreadCounts";
import type { ThreadSummary } from "./api";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Message, SearchPage } from "@dakia/api-types";
import { X } from "@dakia/ui/icons";
import { identity } from "./mailRows";
import { collectMatchingMail } from "./collectMatchingMail";

export function MatchingSelection({ visible, checked, selectedHeads, expanded, accounts, fetchPage, select, busy, setBusy, actions, clear }: {
  visible: Message[]; checked: Set<string>; selectedHeads: Set<string>; expanded: Message[] | undefined; accounts: string[];
  fetchPage: (token: string | null, signal: AbortSignal) => Promise<SearchPage>;
  select: (rows: Message[], expanded: boolean, summaries?: Map<string, ThreadSummary>) => void;
  actions: ReactNode; clear: () => void;
  busy: boolean; setBusy: (value: boolean) => void;
}) {
  const [batch, setBatch] = useState<string[]>([]);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => () => { const current = request.current; request.current = null; current?.abort(); setBusy(false); }, []);
  const allVisible = visible.length > 0 && visible.every(m => selectedHeads.has(identity(m)));
  const someVisible = visible.some(m => selectedHeads.has(identity(m)));
  const offer = !expanded && batch.length > 0 && batch.every(id => selectedHeads.has(id));
  function finish() {
    request.current = null;
    setBusy(false);
    requestAnimationFrame(() => {
      const next = root.current?.querySelector<HTMLButtonElement>(".matching-selection-banner button");
      (next || root.current?.querySelector("input"))?.focus();
    });
  }
  async function expand() {
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError("");
    try {
      const rows = await collectMatchingMail(fetchPage, accounts, controller.signal);
      const summaries = await selectionSummaries(rows, controller.signal);
      if (!controller.signal.aborted) select(rows, true, summaries);
    } catch {
      if (!controller.signal.aborted) setError("Couldn’t check every match. Your selection is still available.");
    } finally {
      if (request.current === controller) finish();
    }
  }
  return <div className="selection-actions matching-selection" role="group" aria-label="Selected message actions" ref={root} hidden={!checked.size}>
    <div className="selection-scope">
    <Tooltip label="Select visible"><label className="visible-selection-control"><input type="checkbox" checked={allVisible}
      ref={input => { if (input) input.indeterminate = someVisible && !allVisible; }} disabled={!visible.length || busy}
      onChange={event => { const rows = event.target.checked ? visible : []; setBatch(rows.map(identity)); setError(""); select(rows, false); }} />
      <span>Select visible</span>
    </label></Tooltip>
    <span role="status">{busy ? "Selecting all matches…" : `${checked.size} selected`}</span>
    <span className="matching-selection-banner">
      {busy ? <button onClick={() => { request.current?.abort(); finish(); }}>Cancel</button>
        : expanded ? <button onClick={() => { setBatch(visible.map(identity)); select(visible, false); }}>Select visible only</button>
        : offer && <button onClick={() => void expand()}>{error ? "Retry selection" : "Select all matches"}</button>}
    </span>
    <Tooltip label="Clear selection"><button className="selection-count" aria-label={busy ? "Clear selection" : `Clear selection (${checked.size} selected)`} onClick={clear}><X size={15} aria-hidden="true" /></button></Tooltip>
    </div>
    {actions}
    {error && <span role="alert">{error}</span>}
  </div>;
}
