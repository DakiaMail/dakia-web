import { Tooltip } from "@dakia/ui";
import { useThreadCounts } from "./useThreadCounts";
import { useEffect, useId, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { Message, Change } from "@dakia/api-types";
import { ChevronDown, X } from "@dakia/ui/icons";
import { api } from "./api";
import { classification, needsAttention } from "./classification";
import { mailRows } from "./mailRows";
export function AttentionStrip({ account, ids, overrides, removed, snoozed, open, act, showAll }: {
  account: string; ids: string[]; overrides: Record<string, Message>; removed: Record<string, unknown>; snoozed: Record<string, unknown>;
  showAll: () => void;
  open: (message: Message) => void; act: (messages: Message[], change: Change) => void;
}) {
  const detailsId = useId();
  // Follow viewport defaults until the reader explicitly chooses a state.
  const [mobile, setMobile] = useState(() => window.matchMedia("(max-width: 600px)").matches);
  const [choice, setChoice] = useState<boolean | null>(() => {
    try {
      const saved = sessionStorage.getItem("dakia-attention-expanded");
      return saved === "true" ? true : saved === "false" ? false : null;
    } catch { return null; }
  });
  const expanded = choice ?? !mobile;
  useEffect(() => {
    const media = window.matchMedia("(max-width: 600px)");
    const update = () => setMobile(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 15000); return () => clearInterval(timer); }, []);
  const attention = useInfiniteQuery({ queryKey: ["mail", account, "INBOX", "", "attention:personal-first-4-30d", ids], initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.search("folder:INBOX", ids, pageParam, undefined, signal, false, false, false, { attention: true }),
    getNextPageParam: (page, _pages, _param, params) => page.continuation && !params.includes(page.continuation) ? page.continuation : undefined,
    enabled: ids.length > 0, refetchInterval: 30000, retry: false,
  });
  const candidates = mailRows([...(attention.data?.pages || []), { rows: Object.values(overrides).filter(m => ids.includes(m.account_id)) }], overrides).filter(m => needsAttention(m, now) && !removed[`${m.account_id}/${m.id}`] && !snoozed[`${m.account_id}/${m.thread_id}`] && m.folder_ids.some(f => f.toUpperCase() === "INBOX"));
  const { messages: rows } = useThreadCounts(candidates);
  if (!rows.length && !attention.isError) return null;
  return <section className="attention-strip" aria-label="Needs attention">
    <button className="attention-toggle" aria-expanded={expanded} aria-controls={detailsId} onClick={() => {
      setChoice(!expanded);
      try { sessionStorage.setItem("dakia-attention-expanded", String(!expanded)); } catch { /* The in-memory choice still works. */ }
    }}>
      <span>{attention.isError && !rows.length ? "Needs attention unavailable" : "Needs attention"}</span>
      {rows.length > 0 && <span className="attention-count">{rows.length}{attention.hasNextPage ? "+" : ""}</span>}
      <ChevronDown size={16} aria-hidden="true" />
    </button>
    <div id={detailsId} className="attention-details" hidden={!expanded}>
      {attention.isError && <p role="status">Couldn’t update attention items. <button onClick={() => void attention.refetch()}>Try again</button></p>}
      {rows.slice(0, 3).map(m => <div className="attention-item" key={`${m.account_id}/${m.id}`}>
        <button className="attention-open" onClick={() => open(m)}>
          <strong dir="auto">{m.subject || "(No subject)"}</strong>
          <span className="attention-meta"><bdi>{m.sender.name || m.sender.email}</bdi>
            <span aria-hidden="true"> · </span>
            {classification(m).attention.filter(a => !a.expires_at || Date.parse(a.expires_at) > now).map(a => a.label).join(" · ") || "Marked for attention"}
          </span>
        </button>
        <Tooltip label="Dismiss attention item"><button className="attention-dismiss" aria-label={`Dismiss attention for ${m.subject || "message"}`} onClick={event => {
          const toggle = event.currentTarget.closest(".attention-strip")?.querySelector<HTMLButtonElement>(".attention-toggle");
          const next = event.currentTarget.closest(".attention-item")?.nextElementSibling?.querySelector<HTMLButtonElement>(".attention-open");
          act([m], { kind: "attention", value: false });
          requestAnimationFrame(() => { if (document.activeElement === document.body) (next?.isConnected ? next : toggle?.isConnected ? toggle : document.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]'))?.focus(); });
        }}><X size={14} aria-hidden="true" /></button></Tooltip>
      </div>)}
      {(rows.length > 3 || attention.hasNextPage) && <button className="attention-more" onClick={showAll}>View all attention items</button>}
    </div>
  </section>;
}
