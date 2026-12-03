import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { Account, AccountCoverage } from "@dakia/api-types";
import { InboxSyncStatus } from "./InboxSyncStatus";
afterEach(cleanup);
const accounts: Account[] = [{ id: "fixture", email: "owner@example.test", display_name: "Work", provider: "imap", state: "ready", revision: 1 }];
const coverage: AccountCoverage[] = [{ account_id: "fixture", folder_ids: ["INBOX"], state: "error", error: "provider_unavailable", inbox: { last_scanned_at: null, refreshing: false, stale: true, last_successful_sync_at: 1796212800n } }];
test("one stale status keeps the successful sync time and disappears on recovery", () => {
  const view = render(<InboxSyncStatus accounts={accounts} coverage={coverage} reconnect={() => {}} />);
  expect(view.getAllByRole("status")).toHaveLength(1);
  expect(view.getByRole("status").textContent).toContain("Retrying automatically. Showing saved mail. Last synced");
  expect(view.container.querySelector("time")?.getAttribute("datetime")).toBe("2026-12-02T12:00:00.000Z");
  view.rerender(<InboxSyncStatus accounts={accounts} coverage={[{ ...coverage[0], state: "pending", error: null, inbox: { ...coverage[0].inbox!, stale: false } }]} reconnect={() => {}} />);
  expect(view.queryByRole("status")).toBeNull();
});
test("authentication failure has a named reconnect action and no duplicate account notice", () => {
  const reconnect = vi.fn();
  const view = render(<InboxSyncStatus accounts={[{ ...accounts[0], state: "reconnect" }]} coverage={[{ ...coverage[0], error: "account_reconnect_required", inbox: undefined }]} reconnect={reconnect} />);
  expect(view.getAllByRole("status")).toHaveLength(1);
  expect(view.getByRole("status").textContent).toContain("No successful sync yet");
  fireEvent.click(view.getByRole("button", { name: "Reconnect Work" }));
  expect(reconnect).toHaveBeenCalledWith({ ...accounts[0], state: "reconnect" });
});

test("a history failure is quiet, even if a different account is genuinely stale", () => {
  const view = render(<InboxSyncStatus accounts={[...accounts, { ...accounts[0], id: "other", display_name: "Other", state: "error" }]}
    coverage={[{ ...coverage[0], inbox: { ...coverage[0].inbox!, stale: false } }, { ...coverage[0], account_id: "other" }]} reconnect={() => {}} />);
  const status = view.getByRole("status");
  expect(status.textContent).not.toContain("Work");
  expect(status.textContent).toContain("Other");
});
