import { test, expect } from "@playwright/test";
import { accounts, messages, content, page as data } from "./fixtures";
for (const width of [390, 360, 1280])
  test("list " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 820 });
    const rows = Array.from({ length: 80 }, (_, i) => ({
      ...messages[i % 2],
      id: "r" + i,
      thread_id: "t" + i,
      provider_id: "p" + i,
      subject: "Sample " + i,
      received_at: new Date(1461000000000 - i * 60000).toISOString(),
    }));
    let count = 0;
    const cursors: string[] = [];
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url()),
        path = url.pathname;
      let json: unknown = [];
      if (path.endsWith("/events"))
        return route.fulfill({
          contentType: "text/event-stream",
          body: ": ready\n\n",
        });
      if (path === "/api/session")
        json = { user_id: "fixture", csrf_token: "fixture" };
      if (path === "/api/accounts") json = accounts;
      if (path === "/api/search") {
        const query = url.searchParams.get("q");
        if (query === "Sample")
          cursors.push(url.searchParams.get("continuation") ?? "head");
        const more = url.search.includes("cursorXYZ");
        if (more) {
          if (url.search.includes("Sample")) count++;
          await new Promise((r) => setTimeout(r, 900));
        }
        json = {
          ...data,
          rows:
            query !== "Sample"
              ? [{ ...rows[0], id: "browse", subject: "Browse only" }]
              : more
                ? [
                    {
                      ...rows[29],
                      provider_id: "alias",
                      received_at: "2026-02-01T00:00:00Z",
                    },
                    { ...rows[29], account_id: "work" },
                    ...rows
                      .slice(30)
                      .reverse()
                      .map((m) => ({
                        ...m,
                        received_at: "2025-01-01T00:00:00Z",
                      })),
                  ]
                : rows.slice(0, 30),
          continuation: more ? null : "cursorXYZ",
        };
      }
      if (path.includes("/messages/"))
        json = {
          ...content,
          message:
            rows.find(
              (m) =>
                path.includes("/" + m.id + "/") || path.endsWith("/" + m.id),
            ) || rows[0],
        };
      if (path.endsWith("/conversation"))
        json = {
          rows: [(json as typeof content).message],
          continuation: null,
          complete: true,
        };
      await route.fulfill({ json });
    });
    await page.goto("/");
    const list = page.locator(".message-list"),
      row = page.locator("[data-message-id]");
    await row.first().waitFor({ timeout: 7000 });
    const shot = async (name: string) => {
      if (process.env.SHOTS)
        await page.screenshot({
          path: process.env.SHOTS + "/" + width + name + ".png",
        });
    };
    await shot("inbox");
    if (width < 600) {
      const view = page.locator(".mobile-view");
      await view.selectOption("conversations");
      await expect(view).toHaveValue("conversations");
      await shot("conversations");
      await view.selectOption("all");
      await page
        .getByRole("button", { name: "Transactions", exact: true })
        .click();
      await page
        .getByRole("button", { name: "All types", exact: true })
        .click();
    }
    const input = page.getByPlaceholder("Search mail");
    await input.fill("Sample");
    await input.press("Enter");
    await page.waitForTimeout(450);
    await shot("search");
    await list.focus();
    await page.keyboard.press("End");
    await page.waitForTimeout(250);
    const anchor = await list.evaluate((el) => {
      const r = Array.from(
        el.querySelectorAll<HTMLElement>("[data-message-id]"),
      ).find(
        (x) => x.getBoundingClientRect().top >= el.getBoundingClientRect().top,
      )!;
      return { id: r.dataset.messageId, y: r.getBoundingClientRect().top };
    });
    await page.waitForTimeout(1300);
    const hit = page.locator('[data-message-id="' + anchor.id + '"]');
    expect(count).toBe(1);
    const drift = async () =>
      Math.abs((await hit.boundingBox({ timeout: 1500 }))!.y - anchor.y);
    const loaded = await drift();
    expect(loaded).toBeLessThanOrEqual(2);
    await hit.locator(".message-open").click();
    await expect(page.locator(".conversation")).toBeVisible();
    await page.goBack();
    await expect(list).toBeVisible();
    await page.waitForTimeout(300);
    const returned = await drift();
    console.log({ width, loaded, returned });
    expect(returned).toBeLessThanOrEqual(2);
    await list.focus();
    await page.keyboard.press("End");
    await expect(page.locator(".tail-end")).toBeInViewport();
    await page.waitForTimeout(400);
    expect(
      await list.evaluate(
        (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
      ),
    ).toBeLessThanOrEqual(2);
    expect(
      await list.evaluate(
        (el) =>
          el.getBoundingClientRect().bottom -
          el.querySelector(".mail-tail")!.getBoundingClientRect().bottom,
      ),
    ).toBeLessThanOrEqual(2);
    const beforeEdge = cursors.length;
    const edgeQueries: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/search" && !url.searchParams.has("attention"))
        edgeQueries.push(url.searchParams.get("q") ?? "");
    });
    const bottom = await list.evaluate((el) => el.scrollTop);
    if (
      width < 600 &&
      page.context().browser()?.browserType().name() === "chromium"
    ) {
      const touch = await page.context().newCDPSession(page);
      for (let n = 0; n < 3; n++) {
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: 150, y: 630 }],
        });
        for (const y of [580, 510, 440, 380])
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: 150, y }],
          });
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
      }
      await touch.detach();
    }
    await list.hover();
    for (let n = 0; n < 4; n++) {
      await page.mouse.wheel(0, 800);
      await page.keyboard.press("PageDown");
    }
    await page.waitForTimeout(250);
    expect(await list.evaluate((el) => el.scrollTop)).toBe(bottom);
    expect(count).toBe(1);
    await expect(list).toBeFocused();
    await page.mouse.move(1, 1);
    await page.waitForTimeout(180);
    await shot("end");
    expect(cursors.length).toBe(beforeEdge);
    expect(edgeQueries).toEqual([]);
    expect(cursors.slice(0, 2)).toEqual(["head", "cursorXYZ"]);
    await expect(row.last()).toHaveAttribute("data-message-id", "work/r29");
    await expect(
      list.locator('[data-message-id="personal/r29"]'),
    ).toBeInViewport();
    await expect(list.locator('[data-message-id$="/r29"]')).toHaveCount(2);
    await expect(page.getByText("Browse only")).toHaveCount(0);
    if (width < 600) await page.locator(".search-return").click();
    else await page.goBack();
    await expect(input).toHaveValue("");
  });

test("empty and partial results are distinct, offline tail does not request a page", async ({
  page,
  context,
}) => {
  let pages = 0;
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    let json: unknown = [];
    if (path.endsWith("/events"))
      return route.fulfill({
        contentType: "text/event-stream",
        body: ": ready\n\n",
      });
    if (path === "/api/session")
      json = { user_id: "fixture", csrf_token: "fixture" };
    if (path === "/api/accounts") json = accounts;
    if (path === "/api/search") {
      const q = url.searchParams.get("q");
      if (url.searchParams.has("continuation")) pages++;
      json =
        q === "nothing"
          ? { ...data, rows: [] }
          : q === "limited"
            ? {
                ...data,
                coverage: data.coverage.map((c) => ({
                  ...c,
                  state: "partial",
                })),
              }
            : q === "delayed"
              ? {
                  ...data,
                  rows: Array.from({ length: 60 }, (_, i) => ({
                    ...messages[0],
                    id: String(i),
                    thread_id: String(i),
                  })),
                  continuation: "more",
                }
              : data;
    }
    await route.fulfill({ json });
  });
  await page.goto("/");
  const search = async (q: string) => {
    const input = page.getByPlaceholder("Search mail");
    await input.fill(q);
    await input.press("Enter");
  };
  await search("nothing");
  await expect(page.getByText("No results", { exact: true })).toBeVisible();
  await search("limited");
  await expect(page.locator(".mail-tail")).toHaveText("Partial results");
  await search("delayed");
  await expect(page.locator('[data-message-id="work/0"]')).toBeAttached();
  await context.setOffline(true);
  await expect(page.locator(".mail-tail")).toHaveText("Offline");
  await page.locator(".message-list").focus();
  await page.keyboard.press("End");
  await expect(page.locator(".mail-tail")).toBeInViewport();
  await expect(page.locator(".tail-end")).toHaveCount(0);
  expect(pages).toBe(0);
});
