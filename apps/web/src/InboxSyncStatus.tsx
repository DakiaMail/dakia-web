import type { Account, AccountCoverage } from "@dakia/api-types";

export function InboxSyncStatus({ accounts, coverage, reconnect }: {
  accounts: Account[];
  coverage: AccountCoverage[];
  reconnect: (account: Account) => void;
}) {
  const stale = accounts.flatMap(account => {
    const status = coverage.find(c => c.account_id === account.id);
    const auth = account.state === "reconnect";
    if (!auth && !status?.inbox?.stale) return [];
    const last = status?.inbox?.last_successful_sync_at;
    const date = last == null ? undefined : new Date(Number(last) * 1000);
    return [{ account, auth, date }];
  });
  if (!stale.length) return null;
  return <div className="inbox-sync-status" role="status" aria-label="Inbox sync status">
    {stale.map(({ account, auth, date }) => <div key={account.id} className="inbox-sync-account">
      <span><strong>{account.display_name || account.email}</strong>: {auth ? "Reconnect to update mail." : "Mail is out of date. Retrying automatically."} Showing saved mail.
        {date ? <> Last synced <time dateTime={date.toISOString()}>{date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>.</> : <> No successful sync yet.</>}
      </span>
      {auth && <button type="button" onClick={() => reconnect(account)} aria-label={`Reconnect ${account.display_name || account.email}`}>Reconnect</button>}
    </div>)}
  </div>;
}
