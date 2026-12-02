// Real Rust HTTP/session/account checks and SQLite queue; only provider IO is
// synthetic. No page.route response substitutes are used by this scenario.
import { test, expect } from "@playwright/test";

test("saved inbox survives reload during acknowledged archive and held live reads", async ({ page, context, playwright, baseURL }) => {
  test.setTimeout(60_000);
  await context.addCookies([{ name: "__Host-dakia", value: "inbox-reload-fixture", url: "https://127.0.0.1:4338/", secure: true, sameSite: "Lax" }]);
  const control = () => page.request.get("/__synthetic/inbox-reload").then(r => r.json());
  const setControl = (state: Record<string, boolean>) => page.request.put("/__synthetic/inbox-reload", { data: state });
  const anonymous = await playwright.request.newContext({ baseURL });
  expect((await anonymous.get("/api/session")).status()).toBe(401);
  expect((await anonymous.get("/api/accounts")).status()).toBe(401);
  await anonymous.dispose();
  await page.goto("/");
  await page.getByRole("tab", { name: "All", exact: true }).click();
  const kept = page.getByRole("checkbox", { name: "Select Saved inbox 2", exact: true });
  const archived = page.getByRole("checkbox", { name: "Select Saved inbox 1", exact: true });
  await expect(kept).toBeVisible();
  await expect(archived).toBeVisible();
  // Wait for the app's real IndexedDB folder save; a memory-only render cannot
  // satisfy the later reload assertion. Never seed or modify private cache data.
  await expect.poll(() => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("dakia-local-mail-v2", 1);
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const request = db.transaction("entries").objectStore("entries").getAll();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result.some((entry: { kind: string; json: string }) => {
          if (entry.kind !== "folder") return false;
          const subjects = JSON.parse(entry.json).pages[0].rows.map((row: { subject: string }) => row.subject);
          return subjects.includes("Saved inbox 1") && subjects.includes("Saved inbox 2");
        }));
      });
    } finally { db.close(); }
  })).toBe(true);
  await archived.focus(); await page.keyboard.press("Space");
  const accepted = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/operations"));
  await page.getByRole("button", { name: "Archive", exact: true }).focus(); await page.keyboard.press("Enter");
  const operation = await (await accepted).json();
  await expect.poll(async () => (await control()).writes).toBe(1);
  await expect.poll(async () => (await control()).readbacks).toBeGreaterThan(0);
  await expect(archived).toHaveCount(0);
  await expect(kept).toBeVisible();
  const statusPath = `/api/accounts/${operation.account_id}/operations/${operation.id}`;
  expect((await (await page.request.get(statusPath)).json()).status).toBe("pending");
  // Authorization is still enforced for other accounts, even for an operation
  // ID that the authenticated user legitimately obtained from their own queue.
  expect((await page.request.get(`/api/accounts/synthetic-other-account/operations/${operation.id}`)).status()).toBe(404);
  await setControl({ hold_inbox: true });
  const waitsBefore = (await control()).inbox_waits;
  const receivedInbox: string[] = [];
  page.on("response", response => { if (new URL(response.url()).pathname === "/api/search") receivedInbox.push(response.url()); });
  // Same context and page retain IndexedDB and operation intent. Session and
  // account APIs remain live; every live Inbox response is held by the server.
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect.poll(async () => (await control()).inbox_waits).toBeGreaterThan(waitsBefore);
  const reloadStarted = Date.now();
  await expect(kept).toBeVisible({ timeout: 2000 });
  expect(Date.now() - reloadStarted).toBeLessThan(2000);
  await expect(archived).toHaveCount(0);
  expect(receivedInbox).toEqual([]);
  expect((await control()).writes).toBe(1);
  expect((await page.request.get("/api/session")).ok()).toBe(true);
  expect((await page.request.get("/api/accounts")).ok()).toBe(true);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.screenshot({ path: "output/playwright/saved-inbox-pending-reload.png" });
  // Arrival transport and its commit must also progress while archive read-back
  // is still held. This catches a verifier monopolizing reconciliation_lane.
  await setControl({ hold_inbox: false, new_mail: true });
  await expect(async () => {
    await page.getByRole("button", { name: "Refresh mail", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "Select Saved inbox 3", exact: true })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 12_000, intervals: [500, 1000] });
  expect((await (await page.request.get(statusPath)).json()).status).toBe("pending");
  await expect(archived).toHaveCount(0);
  expect((await control()).writes).toBe(1);
  await setControl({ hold_verification: false });
  await expect.poll(async () => (await (await page.request.get(statusPath)).json()).status, { timeout: 30_000 }).toBe("applied");
  await expect(page.getByRole("status").filter({ hasText: "Mail action pending verification" })).toHaveCount(0, { timeout: 15_000 });
  await expect(kept).toBeVisible(); await expect(archived).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect((await control()).writes).toBe(1);
  await page.reload();
  await expect(kept).toBeVisible(); await expect(archived).toHaveCount(0);
  expect((await control()).writes).toBe(1);
});
