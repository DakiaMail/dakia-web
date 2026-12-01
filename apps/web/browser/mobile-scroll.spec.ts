import { expect, test, type Page } from "@playwright/test";
import { accounts, page as mail } from "./fixtures";

const messages = mail.rows.map((row, i) => ({
  ...row,
  received_at: new Date(Date.UTC(2026, 9, 28, 12, 0, -i)).toISOString(),
}));

async function openInbox(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const respond = (json: unknown) => route.fulfill({ json });
    if (path === "/api/session") return respond({ user_id: "mobile-scroll", csrf_token: "fixture" });
    if (path === "/api/accounts") return respond(accounts);
    if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" });
    if (path.endsWith("/sync-active")) return respond(false);
    if (path === "/api/search" || path.endsWith("/messages")) return respond({ ...mail, rows: messages, pending: false, continuation: null });
    return respond([]);
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "All", exact: true }).click();
  await expect(page.locator(".message-row").first()).toBeVisible();
}

test("mobile inbox fills the viewport while the last message can clear Compose", async ({ page }) => {
  await openInbox(page);
  await page.locator(".app").evaluate(el => (el as HTMLElement).style.setProperty("--safe-bottom", "24px"));
  const list = page.getByRole("region", { name: "Messages", exact: true });
  const compose = page.getByRole("button", { name: "Compose", exact: true });
  await expect(compose).toBeVisible();
  for (const height of [844, 728]) {
    await page.setViewportSize({ width: 390, height });
    const pane = await list.evaluate(el => {
      const box = el.getBoundingClientRect();
      const bottomHit = document.elementFromPoint(box.left + 12, box.bottom - 8);
      return { bottom: box.bottom, bottomIsScrollable: el.contains(bottomHit) };
    });
    expect(pane).toEqual({ bottom: height - 24, bottomIsScrollable: true });
  }
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  const last = list.getByRole("button", { name: new RegExp(messages.at(-1)!.subject) });
  await expect(last).toBeInViewport();
  const lastBounds = (await last.boundingBox())!;
  const composeBounds = (await compose.boundingBox())!;
  expect(lastBounds.y + lastBounds.height).toBeLessThanOrEqual(composeBounds.y);
});

test("mobile Workspace scroll stops just after Notifications", async ({ page }) => {
  await openInbox(page);
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await page.getByRole("button", { name: "Manage workspace", exact: true }).click();
  const workspace = page.getByRole("main", { name: "Workspace management" });
  const notifications = workspace.getByRole("region", { name: "Notifications", exact: true });
  await expect(notifications).toBeAttached();
  await expect(workspace).toHaveCSS("overscroll-behavior-y", "none");
  const end = await workspace.evaluate(el => {
    el.scrollTop = el.scrollHeight;
    const last = el.querySelector("#workspace-notifications")!.closest("section")!;
    return {
      cardGap: el.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom,
      scrollTop: el.scrollTop,
      rootScroll: document.scrollingElement!.scrollTop,
    };
  });
  expect(end.scrollTop).toBeGreaterThan(0);
  expect(end.rootScroll).toBe(0);
  expect(end.cardGap).toBeGreaterThanOrEqual(0);
  expect(end.cardGap).toBeLessThanOrEqual(20);
  await expect(notifications).toBeInViewport();
  await page.mouse.move(120, 650);
  await page.mouse.wheel(0, 960);
  await expect.poll(() => workspace.evaluate(el => [el.scrollTop, document.scrollingElement!.scrollTop]))
    .toEqual([end.scrollTop, 0]);
});
