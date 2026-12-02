import { test, expect } from "@playwright/test";
import type { Operation } from "@dakia/api-types";
import { accounts, page as mail } from "./fixtures";

test("bulk archive never announces completion while operations are pending", async ({ page }) => {
  const rows = [1, 2].map(i => ({ ...mail.rows[0], account_id: accounts[0].id, id: `pending-bulk-${i}`, thread_id: `pending-bulk-thread-${i}`, subject: `Pending bulk ${i}`, unread: false }));
  const operations = new Map<string, Operation>();
  let posts = 0;
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const respond = (json: unknown) => route.fulfill({ json });
    if (path === "/api/session") return respond({ user_id: "bulk-pending-fixture", csrf_token: "synthetic" });
    if (path === "/api/accounts") return respond([accounts[0]]);
    if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" });
    if (path.endsWith("/operations")) {
      posts++;
      const op = { ...route.request().postDataJSON(), revision: 2, status: "pending" } as Operation;
      operations.set(op.id, op); return respond(op);
    }
    if (path.includes("/operations/")) return respond(operations.get(path.split("/").at(-1)!));
    if (path === "/api/search") return respond({ ...mail, rows: rows.filter(row => ![...operations.values()].some(op => op.target_id === row.id && op.status === "applied")), continuation: null, coverage: [mail.coverage[0]] });
    return respond([]);
  });
  await page.goto("/"); await page.getByRole("tab", { name: "All", exact: true }).click();
  for (const i of [1, 2]) await page.getByRole("checkbox", { name: `Select Pending bulk ${i}`, exact: true }).check();
  // Observe transient announcements as well as the final DOM: a completed-tense
  // toast must not flash even briefly before the provider has settled.
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { bulkArchiveAnnouncements: seen });
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        const text = node.textContent || "";
        if (text.includes("emails archived")) seen.push(text);
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await expect.poll(() => posts).toBe(2);
  await expect(page.locator(".message-row")).toHaveCount(0);
  await expect(page.getByText("2 emails archived.", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { bulkArchiveAnnouncements: string[] }).bulkArchiveAnnouncements)).toEqual([]);
  const [first, second] = [...operations.values()];
  operations.set(first.id, { ...first, status: "applied", revision: 3 });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("dakia-pending-operations:bulk-pending-fixture") || sessionStorage.getItem("dakia-pending-operations:bulk-pending-fixture") || "[]").length)).toBe(1);
  await expect(page.getByText("2 emails archived.", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { bulkArchiveAnnouncements: string[] }).bulkArchiveAnnouncements)).toEqual([]);
  operations.set(second.id, { ...second, status: "applied", revision: 3 });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("dakia-pending-operations:bulk-pending-fixture") || sessionStorage.getItem("dakia-pending-operations:bulk-pending-fixture") || "[]").length)).toBe(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(posts).toBe(2);
});
