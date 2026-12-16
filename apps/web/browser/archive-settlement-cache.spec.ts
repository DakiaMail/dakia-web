import { test, expect, type Page } from "@playwright/test";
import type { Operation } from "@dakia/api-types";
import { classification } from "../src/classification";
import { accounts, page as mail } from "./fixtures";

// Hydration uses this complete query key. Conversations/attention snapshots can have
// the same fixture rows while the All snapshot is still waiting to be saved.
const inboxQuery = (personal = false) => ["mail", "all", "INBOX", "", JSON.stringify({
  revision: "conversations-2", ...(personal ? { conversations: true } : {}),
}), [accounts[0].id]];
async function savedInbox(page: Page, owner: string, personal = false) {
  return page.evaluate(async ({ owner, query }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("dakia-local-mail-v2");
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction("entries").objectStore("entries").get(JSON.stringify([owner, query]));
        request.onsuccess = () => {
          const entry = request.result;
          resolve(entry ? { owner: entry.owner, accounts: entry.accounts, query: entry.query,
            rows: JSON.parse(entry.json).pages[0].rows.map(({ id, account_id, folder_ids }: { id: string; account_id: string; folder_ids: string[] }) => ({ id, account_id, folder_ids })) } : null);
        };
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  }, { owner, query: inboxQuery(personal) });
}

for (const recovery of ["503", "held then 503"] as const) {
  test(`confirmed archive cannot return from saved cache when settlement refresh fails: ${recovery}`, async ({ page }) => {
    const owner = "archive-settlement-fixture";
    const rows = ["Archive settlement target", "Unchanged saved message"].map((subject, i) => ({ ...mail.rows[0], classification: {...classification(mail.rows[0]),conversation_at:mail.rows[0].received_at}, id: `settlement-${i}`, thread_id: `settlement-thread-${i}`, account_id: accounts[0].id, subject, unread: false, folder_ids: ["INBOX"] }));
    let operation: Operation | undefined, offline = false, applied = false, writes = 0, finishedFailedReads = 0, heldReads = 0;
    let releaseReads!: () => void;
    const readsHeld = new Promise<void>(resolve => { releaseReads = resolve; });
    await page.route("**/api/**", async route => {
      const url = new URL(route.request().url()), path = url.pathname;
      if (path === "/api/session") return route.fulfill({ json: { user_id: owner, csrf_token: "synthetic" } });
      if (path === "/api/accounts") return route.fulfill({ json: [accounts[0]] });
      if (path.endsWith("/mailbox-counts")) return route.fulfill({ json: { starred: 0, attention: 0 } });
      if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" });
      if (path.endsWith("/operations")) { writes++; operation = { ...route.request().postDataJSON(), status: "pending", revision: 2 }; return route.fulfill({ json: operation }); }
      if (path.includes("/operations/")) return route.fulfill({ json: { ...operation!, status: applied ? "applied" : "pending", revision: applied ? 3 : 2 } });
      if (path.endsWith("/conversation")) return route.fulfill({ json: { rows: [rows[0]], complete: true, continuation: null } });
      if (path === "/api/search") {
        if (url.searchParams.has("attention")) return route.fulfill({ json: { ...mail, rows: [], continuation: null } });
        if (offline) {
          if (recovery === "held then 503") { heldReads++; await readsHeld; }
          await route.fulfill({ status: 503, json: { code: "unavailable", message: "Synthetic Inbox read unavailable" } });
          if (applied) finishedFailedReads++;
          return;
        }
        // Reproduce the tag trace: Personal was saved before All completed.
        if (!url.searchParams.has("conversations")) await new Promise(resolve => setTimeout(resolve, 400));
        return route.fulfill({ json: { ...mail, rows: applied ? rows.slice(1) : rows, continuation: null, coverage: [mail.coverage[0]] } });
      }
      return route.fulfill({ json: [] });
    });
    await page.addInitScript(owner => {
      const key = "dakia-inbox-tab:" + owner;
      if (localStorage.getItem(key) === null) localStorage.setItem(key, "conversations");
    }, owner);
    await page.goto("/");
    await expect(page.locator(".message-row")).toHaveCount(2);
    const saved = (personal = false) => ({ owner, accounts: [accounts[0].id], query: inboxQuery(personal),
      rows: rows.map(({ id, account_id, folder_ids }) => ({ id, account_id, folder_ids })) });
    await expect.poll(() => savedInbox(page, owner, true)).toEqual(saved(true));
    await Promise.all([
      page.waitForResponse(response => response.url().includes("cache_first=true") && !response.url().includes("conversations")),
      page.getByRole("tab", { name: "All", exact: true }).click(),
    ]);
    await expect(page.locator(".message-row")).toHaveCount(2);
    // Match owner, account scope and selected query, not any folder containing
    // the subjects. Archive intentionally fences queued, unsaved snapshots.
    await expect.poll(() => savedInbox(page, owner)).toEqual(saved());
    const target = page.locator(".message-row").filter({ hasText: rows[0].subject });
    const kept = page.locator(".message-row").filter({ hasText: rows[1].subject });
    await target.getByRole("button", { name: "Archive message", exact: true }).focus(); await page.keyboard.press("Enter");
    await expect.poll(() => writes).toBe(1); await expect(target).toHaveCount(0);
    offline = true;
    await page.reload();
    await expect(page.getByRole("tab", { name: "All", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(kept).toBeVisible(); await expect(target).toHaveCount(0);
    if (recovery === "held then 503") await expect.poll(() => heldReads).toBeGreaterThan(0);
    applied = true; releaseReads();
    await expect.poll(() => page.evaluate(owner => JSON.parse(localStorage.getItem(`dakia-pending-operations:${owner}`) || "[]").length, owner)).toBe(0);
    await expect.poll(() => finishedFailedReads).toBeGreaterThanOrEqual(2);
    await expect(page.getByRole("status").filter({ hasText: "Mail action pending verification" })).toHaveCount(0);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(target).toHaveCount(0);
    await expect(kept).toBeVisible();
    await expect(page.getByRole("alert")).toHaveText("Couldn’t update mail. Showing saved messages.");
    await page.reload();
    await expect(page.getByRole("tab", { name: "All", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(kept).toBeVisible(); await expect(target).toHaveCount(0);
    expect(writes).toBe(1);
    offline = false;
    await page.getByRole("button", { name: "Refresh mail", exact: true }).click();
    await expect(target).toHaveCount(0); await expect(kept).toBeVisible();
  });
}
