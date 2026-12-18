import { Button, Tooltip } from "@dakia/ui";
import { useQuery } from "@tanstack/react-query";
import type { Account, Draft, Submission } from "@dakia/api-types";
import { extraApi } from "./extra-api";
import { Empty, ErrorToast } from "./ui";
import { scheduledTime, submissionLabel } from "./scheduled";
export function DraftList({
  accounts,
  onOpen,
}: {
  accounts: Account[];
  onOpen: (draft: Draft) => void;
}) {
  const query = useQuery({
    queryKey: ["drafts", ...accounts.map((a) => a.id)],
    queryFn: async () =>
      Promise.all(
        accounts.map(async (account) => ({
          account,
          rows: await extraApi
            .drafts(account.id)
            .catch((error) => error as Error),
        })),
      ),
  });
  return (
    <div className="record-list">
      <ErrorToast error={query.error} />
      {query.isPending ? (
        <Empty title="Loading drafts…" />
      ) : (
        query.data?.map(({ account, rows }) => (
          <section key={account.id}>
            <h2>{account.display_name}</h2>
            {rows instanceof Error ? (
              <ErrorToast error={rows} context={account.display_name} />
            ) : rows.length ? (
              rows.map((d) => (
                <Tooltip label={`Open draft: ${d.subject || "(No subject)"}`} key={d.id}><button
                  className="draft-row"
                  onClick={() => onOpen(d)}
                >
                  <b>{d.subject || "(No subject)"}</b>
                  <span>
                    {[...d.to, ...d.cc, ...d.bcc].map((a) => a.email).join(", ") || "No recipients"}
                  </span>
                  <small>{new Date(d.saved_at).toLocaleString()}</small>
                </button></Tooltip>
              ))
            ) : (
              <p>No drafts</p>
            )}
          </section>
        ))
      )}
    </div>
  );
}
export function ScheduledList({
  accounts,
  onSelect,
}: {
  accounts: Account[];
  onSelect: (s: Submission) => void;
}) {
  const query = useQuery({
    queryKey: ["submissions", ...accounts.map((a) => a.id)],
    refetchInterval: 15000,
    queryFn: async () =>
      Promise.all(
        accounts.map(async (account) => ({
          account,
          rows: await extraApi
            .scheduled(account.id)
            .catch((error) => error as Error),
        })),
      ),
  });
  return (
    <div className="record-list scheduled-list">
      <ErrorToast error={query.error} />
      {query.isPending ? <Empty title="Loading scheduled mail…" /> : <>
        {query.data?.every(({ rows }) => !(rows instanceof Error) && !rows.length) && <Empty title="No scheduled messages"><p>Messages you send later will appear here.</p></Empty>}
        {query.data?.map(({ account, rows }) => rows instanceof Error ? <section key={account.id}><h2>{account.display_name}</h2><ErrorToast error={rows} context={account.display_name} /></section> : rows.length > 0 && <section key={account.id}>
          <h2>{account.display_name}</h2>
          {rows.map(({ submission: s, subject, to }) => <article className="scheduled-card" key={s.id}>
            <h3>{subject || "(No subject)"}</h3>
            {to.length > 0 && <p className="scheduled-recipient">To {to.map((a) => a.name || a.email).join(", ")}</p>}
            <p className="scheduled-time"><time dateTime={s.due_at}>{scheduledTime(s)}</time><span>{s.timezone.replaceAll("_", " ")}</span></p>
            <p className="scheduled-state">{submissionLabel(s)}</p>
            <Button variant="secondary" title={["scheduled", "claimed"].includes(s.state) ? "Manage schedule" : "Review delivery"} onClick={() => onSelect(s)}>{["scheduled", "claimed"].includes(s.state) ? "Manage schedule" : "Review delivery"}</Button>
          </article>)}
        </section>)}
      </>}
    </div>
  );
}
