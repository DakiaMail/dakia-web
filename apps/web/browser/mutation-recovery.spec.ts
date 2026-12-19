import { test, expect, type Page } from "@playwright/test";
import type { Operation } from "@dakia/api-types";
import { accounts, page as mail } from "./fixtures";

declare global { interface Window { dakiaArchivedFrames: number; } }

function providerFixture(lostAck = false) {
  const message = { ...mail.rows[0], id: "synthetic-archive", account_id: accounts[0].id, subject: "Synthetic archive recovery", unread: false, revision: 1, folder_ids: ["INBOX"] };
  const operations = new Map<string, Operation>();
  let writes = 0, reads = 0, offline = true;
  const install = async (page: Page) => {
    await page.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      const respond = (value: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(value) });
      if (path === "/api/session") return respond({ user_id: "durable-archive-fixture", csrf_token: "synthetic" });
      if (path === "/api/accounts") return respond(accounts);
      if (path.endsWith("/mailbox-counts")) return respond({ starred: 0, attention: 0 });
      if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" });
      if (path.endsWith("/operations")) {
        writes++;
        const operation = { ...route.request().postDataJSON(), status: "pending", revision: 2 } as Operation;
        operations.set(operation.id, operation);
        if (lostAck) return route.abort("connectionreset");
        return respond(operation);
      }
      if (path.includes("/operations/")) {
        reads++;
        if (offline) return route.fulfill({ status: 503, contentType: "application/json", body: '{"code":"offline","message":"Synthetic read unavailable"}' });
        return respond(operations.get(path.split("/").at(-1)!));
      }
      if (path.endsWith("/conversation")) return respond({ rows: [message], complete: true, continuation: null });
      // Deliberately stale snapshots challenge the optimistic projection.
      if (path === "/api/search" || path.endsWith("/messages")) return respond({ ...mail, rows: [...operations.values()].some(op => op.status === "applied") ? [] : [message], continuation: null });
      return respond([]);
    });
  };
  return { install, writes: () => writes, reads: () => reads, online: () => { offline = false; }, settle: (status: Operation["status"]) => {
    for (const [id, operation] of operations) operations.set(id, { ...operation, status, revision: 3 });
  } };
}

for (const [width, height, theme, lostAck] of [[1480, 980, "dark", false], [390, 540, "light", true]] as const) {
  test(`archive stays optimistic through offline reads and browser restart ${width}`, async ({ page, browser }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme });
    const fixture = providerFixture(lostAck); await fixture.install(page);
    await page.goto("/");
    if (theme === "dark") {
      await page.getByRole("button", { name: "Dakia menu" }).click();
      await page.getByRole("menuitem", { name: "Dark theme", exact: true }).click();
    }
    if (width < 600) await page.getByRole("combobox", { name: "Inbox view" }).selectOption("all");
    else await page.getByRole("tab", { name: "All", exact: true }).click();
    const row = page.locator(".message-row").filter({ hasText: "Synthetic archive recovery" });
    await expect(row).toBeVisible();
    // Exercise the user's row action using keyboard only.
    if (width < 600) {
      await row.getByRole("checkbox").focus(); await page.keyboard.press("Space");
      await page.getByRole("button", { name: "Archive", exact: true }).focus();
    } else {
      await row.locator(".message-open").focus(); await page.keyboard.press("Tab");
      await expect(row.getByRole("button", { name: "Archive message", exact: true })).toBeFocused();
    }
    await page.keyboard.press("Enter");
    await expect(row).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("dakia-pending-operations:durable-archive-fixture") || "[]").length)).toBe(1);
    await expect.poll(fixture.reads).toBeGreaterThan(1);
    await expect(page.getByRole("alert")).toHaveCount(0);
    if (width < 600) {
      await page.getByRole("button", { name: "Open navigation", exact: true }).focus(); await page.keyboard.press("Enter");
      await page.locator(".sidebar").getByRole("button", { name: "Refresh mail", exact: true }).focus(); await page.keyboard.press("Enter");
    } else {
      await page.getByRole("button", { name: "Refresh mail", exact: true }).focus(); await page.keyboard.press("Enter");
    }
    await expect(row).toHaveCount(0);
    await page.screenshot({ path: `output/playwright/mutation-pending-${width}.png`, fullPage: true });
    const storageState = await page.context().storageState();
    await page.close();
    // New browser context restores localStorage, without sessionStorage.
    const restarted = await browser.newContext({ storageState, viewport: { width, height }, colorScheme: theme });
    const next = await restarted.newPage(); await fixture.install(next);
    await next.goto("/");
    await expect.poll(() => next.evaluate(() => JSON.parse(localStorage.getItem("dakia-pending-operations:durable-archive-fixture") || "[]").length)).toBe(1);
    await expect(next.locator(".message-row").filter({ hasText: "Synthetic archive recovery" })).toHaveCount(0);
    expect(fixture.writes()).toBe(1);
    fixture.settle("applied"); fixture.online();
    await expect.poll(() => next.evaluate(() => JSON.parse(localStorage.getItem("dakia-pending-operations:durable-archive-fixture") || "[]").length)).toBe(0);
    await expect(next.getByRole("alert")).toHaveCount(0);
    expect(fixture.writes()).toBe(1);
    await restarted.close();
  });
}

for (const status of ["unconfirmed", "failed"] as const) test(`terminal ${status} is announced once and not repeated after reload`, async ({ page }) => {
  const fixture = providerFixture(); await fixture.install(page);
  await page.goto("/"); await page.getByRole("tab", { name: "All", exact: true }).click();
  await page.locator(".message-row").getByRole("button", { name: "Archive message", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(fixture.writes).toBe(1);
  fixture.settle(status); fixture.online();
  const alert = page.getByRole("alert");
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText(status === "unconfirmed" ? "may have completed" : "could not be verified");
  await expect(page.locator(".message-row").filter({ hasText: "Synthetic archive recovery" })).toBeVisible();
  await page.getByRole("button", { name: "Dismiss mail action error" }).focus(); await page.keyboard.press("Enter");
  await page.reload(); await expect(alert).toHaveCount(0);
  expect(fixture.writes()).toBe(1);
});

test("saved Inbox keeps unaffected mail on reload while archive readback and live Inbox are held", async ({ page }) => {
  const rows = ["Pending archive", "Unaffected saved mail"].map((subject, index) => ({
    ...mail.rows[0], id: `saved-${index}`, thread_id: `gmail-thread:${index + 1}`, account_id: accounts[0].id, subject,
    unread: false, revision: 1, folder_ids: ["INBOX"],
  }));
  let operation: Operation | undefined, providerWrites = 0, authorized = 0, liveHeld = false;
  let releaseReadback!: () => void, releaseInbox!: () => void;
  const readback = new Promise<void>(resolve => releaseReadback = resolve);
  const inbox = new Promise<void>(resolve => releaseInbox = resolve);
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const respond = (value: unknown) => route.fulfill({ json: value });
    if (path === "/api/session") { authorized++; return respond({ user_id: "saved-archive-fixture", csrf_token: "synthetic" }); }
    if (path === "/api/accounts") { authorized++; return respond([{ ...accounts[0], provider: "gmail" }]); }
    if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" });
    if (path.endsWith("/operations")) {
      // Synthetic worker dispatches once and has received Gmail's acknowledgement.
      providerWrites++;
      operation = { ...route.request().postDataJSON(), status: "pending", revision: 2 };
      return respond(operation);
    }
    if (path.endsWith("/conversation")) return respond({ rows: [rows[0]], complete: true, continuation: null });
    if (path.includes("/operations/")) { await readback; return respond({ ...operation!, status: "applied", revision: 3 }); }
    if (path === "/api/search" || path.endsWith("/messages")) {
      if (liveHeld) await inbox;
      return respond({ ...mail, rows: operation && liveHeld ? rows.slice(1) : rows, continuation: null });
    }
    return respond([]);
  });
  await page.goto("/"); await page.getByRole("tab", { name: "All", exact: true }).click();
  await expect(page.locator(".message-row")).toHaveCount(2);
  // Confirm that these are real saved headers before starting the mutation.
  await expect.poll(() => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("dakia-local-mail-v2"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const entries = await new Promise<{ kind: string; json: string }[]>((resolve, reject) => { const request = db.transaction("entries").objectStore("entries").getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    db.close();
    return entries.some(entry => entry.kind === "folder" && entry.json.includes("Unaffected saved mail") && entry.json.includes("Pending archive"));
  })).toBe(true);
  const pendingRow = page.locator(".message-row").filter({ hasText: "Pending archive" });
  await pendingRow.getByRole("button", { name: "Archive message", exact: true }).focus(); await page.keyboard.press("Enter");
  await expect(pendingRow).toHaveCount(0); await expect.poll(() => providerWrites).toBe(1);
  liveHeld = true;
  await page.addInitScript(() => {
    window.dakiaArchivedFrames = 0;
    const sample = () => {
      if ([...document.querySelectorAll(".message-row")].some(row => row.textContent?.includes("Pending archive"))) window.dakiaArchivedFrames++;
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await page.reload();
  // Session and account authorization succeeds; no live Inbox response can arrive.
  await expect.poll(() => authorized).toBe(4);
  await expect(page.locator(".message-row").filter({ hasText: "Unaffected saved mail" })).toBeVisible({ timeout: 2000 });
  await expect(pendingRow).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("dakia-pending-operations:saved-archive-fixture") || "[]").length)).toBe(1);
  expect(providerWrites).toBe(1);
  expect(await page.evaluate(() => window.dakiaArchivedFrames)).toBe(0);
  releaseReadback(); releaseInbox();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("dakia-pending-operations:saved-archive-fixture") || "[]").length)).toBe(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".message-row")).toHaveCount(1);
  expect(providerWrites).toBe(1);
});

test("bulk archive persists queued intent without a redundant toast", async ({ page }) => {
  const fixture = providerFixture(); await fixture.install(page);
  await page.goto("/"); await page.getByRole("tab", { name: "All", exact: true }).click();
  // Repeat the one synthetic row on another account to exercise a real bulk action.
  let writes = 0;
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/operations")) { writes++; return route.fulfill({ json: { ...route.request().postDataJSON(), status: "pending", revision: 2 } }); }
    if (path.includes("/operations/")) return route.fulfill({ json: { status: "pending" } });
    if (path === "/api/search" || path.endsWith("/messages")) return route.fulfill({ json: { ...mail, rows: accounts.map((account, index) => ({ ...mail.rows[0], id: `bulk-pending-${index}`, account_id: account.id, subject: `Bulk pending ${index}`, unread: false })), continuation: null } });
    if (path === "/api/session") return route.fulfill({ json: { user_id: "durable-archive-fixture", csrf_token: "synthetic" } });
    if (path === "/api/accounts") return route.fulfill({ json: accounts });
    return route.fulfill({ json: [] });
  });
  await page.reload();
  for (const index of [0, 1]) await page.getByRole("checkbox", { name: `Select Bulk pending ${index}`, exact: true }).check();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await expect.poll(() => writes).toBe(2);
  await expect(page.getByText("2 mail actions queued.", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/emails archived|emails moved to Trash/i)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("dakia-pending-operations:durable-archive-fixture") || "[]").length)).toBe(2);
});
