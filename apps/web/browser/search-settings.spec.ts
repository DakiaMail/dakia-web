import { test, expect } from "@playwright/test";
import { accounts, page as mail } from "./fixtures";
for (const theme of ["light", "dark"]) for (const viewport of [{ width: 1480, height: 820 }, { width: 390, height: 568 }, { width: 1024, height: 500 }]) {
  test(`keyword-only settings keyboard ${theme} ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    let policyCalls = 0;
    await page.route("**/api/**", route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/session") return route.fulfill({ json: { user_id: "search-fixture", csrf_token: "synthetic" } });
      if (path === "/api/accounts") return route.fulfill({ json: accounts });
      if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" });
      if (path.endsWith("/sync-active")) return route.fulfill({ json: false });
      if (path === "/api/search/settings") {
        policyCalls++;
        return route.fulfill({ status: 404 });
      }
      if (path === "/api/translation/settings") return route.fulfill({ json: { mode: "host", can_manage: false } });
      if (path === "/api/search" || path.endsWith("/messages")) return route.fulfill({ json: mail });
      return route.fulfill({ json: [] });
    });
    await page.addInitScript(value => localStorage.setItem("dakia-theme", value), theme);
    await page.goto("/");
    if (viewport.width < 600) { await page.getByRole("button", { name: "Open navigation" }).focus(); await page.keyboard.press("Enter"); }
    await page.getByRole("button", { name: "Settings" }).focus(); await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Email accounts", exact: true })).toBeFocused();
    const section = page.getByRole("region", { name: "Search", exact: true });
    await expect(section).toHaveCount(0);
    await page.reload();
    if (viewport.width < 600) { await page.getByRole("button", { name: "Open navigation" }).focus(); await page.keyboard.press("Enter"); }
    await page.getByRole("button", { name: "Settings" }).focus(); await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Email accounts", exact: true })).toBeVisible();
    await expect(section).toHaveCount(0);
    expect(policyCalls).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.goBack();
    await expect(page.getByRole("main", { name: "Settings" })).toHaveCount(0);
  });
}
