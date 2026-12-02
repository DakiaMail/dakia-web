import { test, expect } from "@playwright/test";
import type { Operation } from "@dakia/api-types";
import { accounts, page as mail } from "./fixtures";

test("confirmed archive cannot return from saved cache when settlement refresh fails", async ({ page }) => {
  const owner = "archive-settlement-fixture";
  const rows = ["Archive settlement target", "Unchanged saved message"].map((subject, i) => ({ ...mail.rows[0], id: `settlement-${i}`, thread_id: `settlement-thread-${i}`, account_id: accounts[0].id, subject, unread: false, folder_ids: ["INBOX"] }));
  let operation: Operation | undefined, offline = false, applied = false, writes = 0, finishedFailedReads = 0;
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session") return route.fulfill({ json: { user_id: owner, csrf_token: "synthetic" } });
    if (path === "/api/accounts") return route.fulfill({ json: [accounts[0]] });
    if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" });
    if (path.endsWith("/operations")) { writes++; operation = { ...route.request().postDataJSON(), status: "pending", revision: 2 }; return route.fulfill({ json: operation }); }
    if (path.includes("/operations/")) return route.fulfill({ json: { ...operation!, status: applied ? "applied" : "pending", revision: applied ? 3 : 2 } });
    if (path === "/api/search") {
      if (offline) {
        await route.fulfill({ status: 503, json: { code: "unavailable", message: "Synthetic Inbox read unavailable" } });
        if (applied) finishedFailedReads++;
        return;
      }
      return route.fulfill({ json: { ...mail, rows: applied ? rows.slice(1) : rows, continuation: null, coverage: [mail.coverage[0]] } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/"); await page.getByRole("tab", { name: "All", exact: true }).click();
  await expect(page.locator(".message-row")).toHaveCount(2);
  await expect.poll(() => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("dakia-local-mail-v2"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    try { return await new Promise<boolean>((resolve, reject) => { const r = db.transaction("entries").objectStore("entries").getAll(); r.onsuccess = () => resolve(r.result.some((e: { kind: string; json: string }) => e.kind === "folder" && e.json.includes("Archive settlement target") && e.json.includes("Unchanged saved message"))); r.onerror = () => reject(r.error); }); }
    finally { db.close(); }
  })).toBe(true);
  const target = page.locator(".message-row").filter({ hasText: rows[0].subject });
  const kept = page.locator(".message-row").filter({ hasText: rows[1].subject });
  await target.getByRole("button", { name: "Archive message", exact: true }).focus(); await page.keyboard.press("Enter");
  await expect.poll(() => writes).toBe(1); await expect(target).toHaveCount(0);
  offline = true;
  await page.reload(); await expect(kept).toBeVisible(); await expect(target).toHaveCount(0);
  applied = true;
  await expect.poll(() => page.evaluate(owner => JSON.parse(localStorage.getItem(`dakia-pending-operations:${owner}`) || "[]").length, owner)).toBe(0);
  await expect.poll(() => finishedFailedReads).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole("status").filter({ hasText: "Mail action pending verification" })).toHaveCount(0);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(target).toHaveCount(0);
  await expect(kept).toBeVisible(); await expect(page.getByRole("alert")).toHaveCount(0);
  await page.reload(); await expect(kept).toBeVisible(); await expect(target).toHaveCount(0);
  expect(writes).toBe(1);
  offline = false;
  await page.getByRole("button", { name: "Refresh mail", exact: true }).click();
  await expect(target).toHaveCount(0); await expect(kept).toBeVisible();
});
