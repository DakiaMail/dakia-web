import { test, expect } from "@playwright/test";
import { accounts, page as mail } from "./fixtures";

for (const width of [390, 1480]) for (const dark of [false, true]) {
  test(`saved inbox stays usable through stale recovery and reauthentication ${width} ${dark}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 640 : 900 });
    await page.addInitScript(dark => localStorage.setItem("dakia-theme", dark ? "dark" : "light"), dark);
    let phase: "fresh" | "slow" | "stale" | "history" | "auth" | "network" = "fresh";
    let release: (() => void) | undefined;
    let searches = 0;
    await page.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/session") return route.fulfill({ json: { user_id: "readiness-fixture", csrf_token: "synthetic" } });
      if (path === "/api/accounts") return route.fulfill({ json: accounts.map(a => ({ ...a, state: phase === "auth" && a.id === "work" ? "reconnect" : a.state })) });
      if (path === "/api/accounts/gmail" || path === "/api/accounts/microsoft") return route.fulfill({ json: { enabled: false } });
      if (path.endsWith("/sync-active")) return route.fulfill({ json: false });
      if (path === "/api/search") {
        const explicit = new URL(route.request().url()).searchParams.get("refresh") === "true";
        if (explicit) searches++;
        if (phase === "slow" && explicit) await new Promise<void>(resolve => { release = resolve; });
        if (phase === "network") return route.fulfill({ status: 503, json: { code: "provider_unavailable", message: "Routine refresh failed" } });
        return route.fulfill({ json: { ...mail, pending: false, continuation: null, coverage: accounts.map(a => ({
          account_id: a.id, folder_ids: ["INBOX"], state: a.id === "work" && phase === "history" ? "error" : "complete",
          error: a.id === "work" && phase === "history" ? "provider_unavailable" : null,
          inbox: { stale: a.id === "work" && phase === "stale", refreshing: false, last_scanned_at: null, last_successful_sync_at: 1796212800 },
        })) } });
      }
      return route.fulfill({ json: [] });
    });
    await page.goto("/");
    const subject = page.getByText("A few thoughts on the launch", { exact: true });
    const refresh = page.locator(".header-refresh");
    const trigger = async () => {
      if (width <= 600) {
        await page.getByRole("button", { name: "Open navigation" }).focus();
        await page.keyboard.press("Enter");
        await page.locator(".sidebar .header-refresh").focus();
        await page.keyboard.press("Enter");
      } else {
        await refresh.focus();
        await refresh.press("Enter");
      }
    };
    const refreshResponse = () => Promise.all([
      page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname === "/api/search" && url.searchParams.get("refresh") === "true";
      }),
      trigger(),
    ]);
    const status = page.getByRole("status", { name: "Inbox sync status" });
    await expect(subject).toBeVisible();
    phase = "slow";
    const before = searches;
    await trigger();
    await expect.poll(() => searches).toBeGreaterThan(before);
    await trigger();
    await expect(subject).toBeVisible();
    expect(searches).toBe(before + 1);
    phase = "stale";
    release!();
    await expect(status).toContainText("Work: Mail is out of date. Retrying automatically. Showing saved mail. Last synced");
    await expect(status.locator("time")).toHaveAttribute("datetime", "2026-12-02T12:00:00.000Z");
    await expect(page.locator(".dakia-toast-stack")).not.toContainText("Couldn’t update inbox");
    await expect(page.locator(".inbox-sync-account")).toHaveCount(1);
    if (width > 600) await refresh.press("Escape");
    await page.screenshot({ path: new URL(`../../../verification/inbox-readiness-${width}-${dark}-stale.png`, import.meta.url).pathname });
    phase = "fresh";
    await trigger();
    await expect(status).toHaveCount(0);
    phase = "history";
    await refreshResponse();
    await expect(status).toHaveCount(0);
    await expect(subject).toBeVisible();
    phase = "network";
    await refreshResponse();
    await expect(status).toHaveCount(0);
    await expect(page.locator(".dakia-toast-stack")).not.toContainText("Routine refresh failed");
    phase = "auth";
    await page.reload();
    const reconnect = page.getByRole("button", { name: "Reconnect Work", exact: true });
    await expect(reconnect).toBeVisible();
    // Follow the actual keyboard order from refresh through compose to reconnect.
    if (width <= 600) await page.getByRole("button", { name: "Compose", exact: true }).focus();
    else await refresh.focus();
    await page.keyboard.press("Tab");
    await expect(reconnect).toBeFocused();
    await reconnect.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCSS("opacity", "1");
    await page.screenshot({ path: new URL(`../../../verification/inbox-readiness-${width}-${dark}-reconnect.png`, import.meta.url).pathname });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(reconnect).toBeFocused();
    await page.reload();
    await expect(reconnect).toBeVisible();
    await expect(subject).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    phase = "fresh";
    await page.reload();
    await expect(status).toHaveCount(0);
    await expect(subject).toBeVisible();
  });
}
