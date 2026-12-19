import { test, expect } from "@playwright/test";
import { accounts, page as data, messages } from "./fixtures";
test.use({
  isMobile: true,
  hasTouch: true,
  reducedMotion: "no-preference",
  userAgent:
    "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36",
});
test("natural touch landing, inertia, repeated edge and native chip pan", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let calls = 0;
  await page.route("**/api/**", async (route) => {
    const u = new URL(route.request().url()),
      path = u.pathname;
    if (path.endsWith("/events"))
      return route.fulfill({
        contentType: "text/event-stream",
        body: ": ready\n\n",
      });
    let json: unknown = [];
    if (path === "/api/search") json = { ...data, rows: [] };
    if (path === "/api/session")
      json = { user_id: "test", csrf_token: "fixture" };
    if (path === "/api/accounts") json = accounts;
    if (path === "/api/search" && u.searchParams.get("q") === "Touch") {
      const n = u.searchParams.has("continuation") ? 1 : 0;
      if (n) {
        calls++;
        await page.waitForTimeout(800);
      }
      json = {
        ...data,
        rows: Array.from({ length: 32 }, (_, i) => ({
          ...messages[0],
          id: "item" + (32 * n + i),
          thread_id: "thread" + (32 * n + i),
          subject: "Touch item " + (32 * n + i),
          received_at: new Date(
            1700000000000 - (32 * n + i) * 60000,
          ).toISOString(),
        })),
        continuation: n ? null : "next",
      };
    }
    return route.fulfill({ json });
  });
  await page.goto("/");
  const list = page.locator(".message-list"),
    rail = page.locator(".email-type-filters");
  await expect(list).toBeVisible();
  const client = await page.context().newCDPSession(page);
  const offset = () =>
    list.evaluate((e) => e.firstElementChild!.getBoundingClientRect().top);
  let during = 0;
  const flick = async (x: number, y: number, dx: number, dy: number) => {
    await client.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    for (let i = 1; i <= 6; i++) {
      await page.waitForTimeout(21);
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x + i * dx, y: y + i * dy }],
      });
    }
    during = await offset();
    await client.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  };
  await flick(310, 86, -32, 0);
  await expect
    .poll(() => rail.evaluate((e) => e.scrollLeft))
    .toBeGreaterThan(0);
  await expect(page.locator(".mobile-view")).toBeInViewport();
  const input = page.getByPlaceholder("Search mail");
  await input.fill("Touch");
  await input.press("Enter");
  await expect(page.locator("[data-message-id]").first()).toBeVisible();
  const pos = () => list.evaluate((e) => e.scrollTop);
  await flick(182, 740, 0, -65);
  const lift = await pos();
  await page.waitForTimeout(270);
  const coast = await pos();
  console.log({ lift, coast });
  expect(coast).toBeGreaterThan(lift);
  for (let i = 0; i < 4 && !calls; i++) await flick(182, 740, 0, -65);
  await expect.poll(() => calls).toBe(1);
  await expect(page.locator(".tail-end")).toBeAttached();
  // Inertia varies with frame cadence. A visible footer can still be a few
  // pixels short of the boundary, where the next gesture must scroll normally.
  const remaining = () =>
    list.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop);
  for (let i = 0; i < 10 && (await remaining()) > 0; i++) {
    await flick(182, 740, 0, -65);
    await page.waitForTimeout(200);
  }
  await expect(page.locator(".tail-end")).toBeInViewport();
  await page.waitForTimeout(400);
  expect(await remaining()).toBe(0);
  const origin = await offset();
  const atEnd = await pos();
  await flick(180, 740, 0, -65);
  await page.waitForTimeout(500);
  expect(await pos()).toBe(atEnd);
  expect(calls).toBe(1);
  console.log({
    atEnd,
    calls,
    pull: origin - during,
    after: origin - (await offset()),
  });
  expect(origin - during).toBeGreaterThan(9);
  expect(origin - during).toBeLessThanOrEqual(14);
  expect(await offset()).toBe(origin);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await flick(180, 740, 0, -65);
  expect(during).toBe(origin);
  expect(calls).toBe(1);
});
