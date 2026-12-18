import { test, expect, type Locator, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { accounts, content, page as mail } from "./fixtures";
import { classification } from "../src/classification";
import type { UnsubscribeAction } from "../src/Unsubscribe";
async function fixture(page: Page, action: UnsubscribeAction | null, fail = false, rows = mail.rows) {
  const mutations: { path: string; body: unknown }[] = [];
  const accepted = new Set<string>();
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const respond = (value: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
    if (method !== "GET") mutations.push({ path, body: route.request().postDataJSON() });
    if (path === "/api/session") return respond({ user_id: "fixture", csrf_token: "fixture-csrf" });
    if (path === "/api/accounts") return respond(accounts);
    if (path.endsWith("/mailbox-counts")) return respond({ starred: 0, attention: 0 });
    if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ":connected\n\n" });
    if (path.endsWith("/sender-mail")) return respond({ rows: [], count: 0, cutoff: new Date().toISOString(), after: null });
    if (path === "/api/search") return respond({ ...mail, rows });
    if (path.endsWith("/unsubscribe")) {
      if (method === "GET") return respond(action && accepted.has(path) ? { ...action, attempt_status: "request_accepted" } : action);
      expect(route.request().headers()["x-csrf-token"]).toBe("fixture-csrf");
      if (fail) return respond({ code: "unsubscribe_result_unknown", message: "not confirmed" }, 502);
      accepted.add(path);
      return route.fulfill({ status: 204 });
    }
    if (path.includes("/messages/")) return respond({ ...content, message: mail.rows.find(m => path.endsWith(m.id)) || content.message });
    if (path.endsWith("/operations")) return respond({ ...route.request().postDataJSON(), status: "applied", revision: 2 });
    if (path.includes("/drafts/") && method === "PUT") return respond({ ...route.request().postDataJSON(), revision: 1 });
    if (path.endsWith("/recipients")) return respond([]);
    return respond([]);
  });
  await page.goto("/");
  return mutations;
}
async function open(page: Page) { await page.getByRole("button", { name: /Maya Chen/ }).click(); }
function successNotice(page: Page) { return page.getByRole("status").filter({ hasText: "Unsubscribe request sent" }); }
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let i = 0; i < 160 && !await target.evaluate(el => el === document.activeElement); i++) await page.keyboard.press("Tab");
  await expect(target).toBeFocused();
}
for (const mobile of [false, true]) for (const dark of [false, true]) {
  const label = `${mobile ? "mobile" : "desktop"}-${dark ? "dark" : "light"}`;
  test(`one-click unsubscribe and canonical branding ${label}`, async ({ page }) => {
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1480, height: 980 });
    await page.addInitScript(dark => localStorage.setItem("dakia-theme", dark ? "dark" : "light"), dark);
    const action = { kind: "one_click" as const, url: "https://newsletter.example.org/unsubscribe?token=synthetic" };
    const mutations = await fixture(page, action);
    if (mobile) await page.getByRole("button", { name: "Open navigation" }).click();
    const image = page.locator(".brand img");
    await expect(image).toBeVisible();
    expect(await image.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
    const logo = await page.request.get("/dakia-icon-512.png");
    // Compare the served logo with the current repository asset.
    expect(createHash("sha256").update(await logo.body()).digest("hex")).toBe(createHash("sha256").update(readFileSync(new URL("../public/dakia-icon-512.png", import.meta.url))).digest("hex"));
    await page.screenshot({ path: `artifacts/branding-${label}.png`, animations: "disabled" });
    if (mobile) await page.getByRole("complementary").getByRole("button", { name: "Close navigation" }).click();
    await open(page);
    const trigger = page.getByRole("button", { name: "Unsubscribe", exact: true });
    await trigger.click();
    await expect(successNotice(page)).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await page.screenshot({ path: `artifacts/unsubscribe-toast-reader-${label}.png`, animations: "disabled" });
    const review = page.getByRole("button", { name: "Review sender mail" });
    await tabTo(page, review);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Review sender mail" });
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("Review sender mail");
    await expect(dialog.getByRole("region", { name: "Previous sender mail" })).toBeVisible();
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.width).toBeLessThan(page.viewportSize()!.width);
    expect(bounds.height).toBeLessThan(page.viewportSize()!.height);
    await expect(dialog.getByRole("button", { name: "Done" })).toBeFocused();
    expect(mutations.filter(m => m.path.endsWith("/unsubscribe"))).toEqual([{ path: "/api/accounts/work/messages/m0/unsubscribe", body: { expected_action: action } }]);
    await page.screenshot({ path: `artifacts/sender-review-${label}.png`, animations: "disabled" });
    await page.keyboard.press("Shift+Escape");
    await page.keyboard.press("?");
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
    await page.keyboard.press(mobile ? "Escape" : "Enter");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const theme of ["light", "dark"]) for (const { width, height } of [{ width: 320, height: 420 }, { width: 1440, height: 900 }]) test(`newsletter success toast stays compact and leaves focus in place at ${width} in ${theme}`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await page.addInitScript(theme => localStorage.setItem("dakia-theme", theme), theme);
  const action = { kind: "one_click" as const, url: "https://newsletter.example.org/unsubscribe?token=synthetic" };
  const first = mail.rows[0];
  const newsletter = { ...first, classification: { ...classification(first), types: ["newsletter" as const] } };
  const mutations = await fixture(page, action, false, [newsletter]);
  const trigger = page.getByRole("button", { name: "Unsubscribe", exact: true });
  const notice = successNotice(page);
  const toast = page.locator(".dakia-toast").filter({ has: notice });
  const dismiss = toast.getByRole("button", { name: "Dismiss unsubscribe notification" });
  await page.clock.install();

  async function openWithKeyboard() {
    await tabTo(page, trigger);
    await page.keyboard.press("Enter");
    await expect(notice).toBeVisible();
    await expect(trigger).toBeFocused();
  }

  await openWithKeyboard();
  await expect(notice).toHaveAttribute("aria-live", "polite");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(toast).toBeInViewport({ ratio: 1 });
  const bounds = (await toast.boundingBox())!;
  expect(bounds.width).toBeLessThan(width);
  expect(bounds.height).toBeLessThan(80);
  expect(bounds.y).toBeGreaterThan(height / 2);
  await page.screenshot({ path: `artifacts/unsubscribe-toast-${width}-${theme}.png`, animations: "disabled" });
  await tabTo(page, dismiss);
  await expect(dismiss).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(notice).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await page.reload();
  await openWithKeyboard();
  await page.clock.fastForward(8000);
  await expect(notice).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(mutations.filter(m => m.path.endsWith("/unsubscribe"))).toHaveLength(1);
});

for (const viewport of [{ width: 667, height: 300 }, { width: 1280, height: 420 }]) {
  test(`compact dialog scrolls long content and keeps dismissal visible at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => localStorage.setItem("dakia-theme", "dark"));
    const senderRows = Array.from({ length: 10 }, (_, index) => ({
      ...mail.rows[0], id: `sender-${index}`, subject: `A previous newsletter ${index + 1}`,
    }));
    const action = { kind: "one_click" as const, url: "https://newsletter.example.org/unsubscribe?token=synthetic" };
    const mutations = await fixture(page, action);
    await page.route("**/sender-mail*", route => route.fulfill({ json: {
      rows: senderRows, count: senderRows.length, cutoff: new Date().toISOString(), after: null,
    } }));

    await open(page);
    const trigger = page.getByRole("button", { name: "Unsubscribe", exact: true });
    await trigger.click();
    await page.getByRole("button", { name: "Review sender mail" }).click();
    const dialog = page.getByRole("dialog", { name: "Review sender mail" });
    const done = dialog.getByRole("button", { name: "Done" });
    const review = dialog.getByRole("button", { name: "Review emails" });
    await expect(done).toBeFocused();
    await expect(review).toBeEnabled();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: /^Move .* to Trash$/ })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(review).toBeFocused();
    await page.keyboard.press("Space");

    const lastEmail = dialog.getByRole("button", { name: /^A previous newsletter 10\b/ });
    for (let i = 0; i < senderRows.length; i++) await page.keyboard.press("Tab");
    await expect(lastEmail).toBeFocused();
    await expect(lastEmail).toBeInViewport();
    await expect(done).toBeInViewport();
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: `artifacts/sender-review-overflow-${viewport.width}.png`, animations: "disabled" });

    if (viewport.width === 667) await page.goBack();
    else await page.mouse.click(10, 10);
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(mutations.filter(m => m.path.endsWith("/unsubscribe"))).toHaveLength(1);
    expect(mutations.filter(m => m.path.endsWith("/sender-cleanups"))).toHaveLength(0);
  });
}

for (const { width, dark, host } of [
  { width: 390, dark: false, host: "substack.com" },
  { width: 320, dark: true, host: "unsubscribe." + "a".repeat(55) + ".example.org" },
  { width: 1480, dark: false, host: "substack.com" },
  { width: 1480, dark: true, host: "substack.com" },
]) {
  test(`reader styles web unsubscribe beside sender metadata at ${width} ${dark ? "dark" : "light"}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(dark => localStorage.setItem("dakia-theme", dark ? "dark" : "light"), dark);
    const url = `https://${host}/unsubscribe?token=synthetic`;
    const mutations = await fixture(page, { kind: "web", url });
    await open(page);
    const article = page.getByRole("region", { name: "Message from Maya Chen" });
    const trigger = article.getByRole("link", { name: `Unsubscribe ${host}` });
    await expect(trigger).toHaveAttribute("href", url);
    await expect(trigger).toHaveAttribute("target", "_blank");
    await expect(trigger).toHaveAttribute("referrerpolicy", "no-referrer");
    const sender = await article.locator(".conversation-sender").boundingBox();
    const box = await trigger.boundingBox();
    expect(sender).not.toBeNull();
    expect(box).not.toBeNull();
    expect(Math.abs(sender!.x - box!.x)).toBeLessThanOrEqual(1);
    expect(box!.height).toBeGreaterThanOrEqual(width <= 600 ? 44 : 32);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await expect(trigger).toHaveCSS("border-top-width", "1px");
    await expect(trigger).toHaveCSS("text-decoration-line", "none");
    await expect(trigger.locator(".unsubscribe-domain")).toHaveCSS("text-overflow", "ellipsis");
    await trigger.focus();
    await expect(trigger).toBeFocused();
    expect(mutations.filter(m => m.path.endsWith("/unsubscribe"))).toHaveLength(0);
    await article.screenshot({ path: `artifacts/unsubscribe-reader-${width}-${dark ? "dark" : "light"}.png`, animations: "disabled" });
  });
}
test("webpages require an explicit link; mailto sends directly without a composer", async ({ page }) => {
  const mutations = await fixture(page, { kind: "web", url: "https://newsletter.example.org/leave?token=fixture" });
  await open(page);
  await expect(page.getByRole("link", { name: "Unsubscribe newsletter.example.org" })).toHaveAttribute("href", "https://newsletter.example.org/leave?token=fixture");
  expect(mutations.filter(m => m.path.endsWith("/unsubscribe"))).toHaveLength(0);
  await page.route("**/api/**/unsubscribe", route => {
    if (route.request().method() === "GET") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ kind: "mailto", to: "listunsubscribe-synthetic@email.example.org", subject: "Unsubscribe", body: "Please remove me.\n<not markup>" }) });
    mutations.push({ path: "/unsubscribe-mailto", body: route.request().postDataJSON() });
    return route.fulfill({ status: 204 });
  });
  await page.reload(); await expect(page.getByRole("region", { name: "Reading pane" })).toBeVisible();
  await page.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  await expect(successNotice(page)).toBeVisible();
  await expect(page.getByLabel("To", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Review email", exact: true })).toHaveCount(0);
  expect(mutations.filter(m => m.path === "/unsubscribe-mailto")).toHaveLength(1);
});
test("unsupported, hostile and failed actions never silently send or retry", async ({ page }) => {
  const mutations = await fixture(page, null);
  await open(page);
  await expect(page.getByText("Hi Alex,", { exact: true })).toHaveCount(0); // rendered in sandbox, not app DOM
  await expect(page.getByRole("button", { name: "Unsubscribe", exact: true })).toHaveCount(0);
  await page.route("**/api/**/unsubscribe", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ kind: "web", url: "javascript:alert(1)" }) }));
  await page.reload(); await expect(page.getByRole("region", { name: "Reading pane" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Unsubscribe", exact: true })).toHaveCount(0);
  await page.unroute("**/api/**/unsubscribe");
  await page.route("**/api/**/unsubscribe", route => {
    if (route.request().method() === "GET") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ kind: "one_click", url: "https://newsletter.example.org/u" }) });
    mutations.push({ path: "/unsubscribe", body: {} });
    return route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ code: "unknown", message: "private provider error" }) });
  });
  await page.reload(); await expect(page.getByRole("region", { name: "Reading pane" })).toBeVisible();
  await page.getByRole("button", { name: "Unsubscribe", exact: true }).click();

  await expect(page.locator(".dakia-toast-stack").getByRole("alert")).toContainText("No further request will be sent");
  await expect(page.getByRole("button", { name: "Confirm unsubscribe" })).toHaveCount(0);
  await page.screenshot({ path: "artifacts/unsubscribe-error-desktop-light.png", animations: "disabled" });
  expect(mutations.filter(m => m.path === "/unsubscribe")).toHaveLength(1);
});
test("favicon, touch and install icons are real canonical assets; login is branded", async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ code: "login_required", message: "Login required" }) }));
  await page.goto("/");
  await expect(page.getByRole("img", { name: "Dakia" })).toBeVisible();
  await expect(page.locator('link[rel="icon"][type="image/x-icon"]')).toHaveAttribute("href", "/favicon.ico");
  const manifest = await (await page.request.get("/manifest.webmanifest")).json();
  expect(manifest.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ sizes: "192x192", purpose: "any" }),
    expect.objectContaining({ sizes: "512x512", purpose: "any" }),
    expect.objectContaining({ sizes: "512x512", purpose: "maskable" }),
  ]));
  for (const path of ["/favicon-32.png", "/apple-touch-icon.png", ...manifest.icons.map((i: { src: string }) => i.src)]) {
    const response = await page.request.get(path);
    expect(response.ok()).toBe(true);
    expect(response.headers()["content-type"]).toContain("image/png");
    expect((await response.body()).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  }
  await page.screenshot({ path: "artifacts/branding-login-light.png" });
});

for (const dark of [false, true]) for (const narrow of [false, true]) test(`Substack fallback is deliberate and survives reload ${dark}-${narrow}`, async ({ page }) => {
  await page.setViewportSize(narrow ? { width: 390, height: 500 } : { width: 1480, height: 980 });
  await page.addInitScript(dark => localStorage.setItem("dakia-theme", dark ? "dark" : "light"), dark);
  const action = { kind: "one_click" as const, url: "https://example-publication.substack.com/action/disable_email?token=synthetic" };
  await fixture(page, action);
  let status: string | null = null;
  let writes = 0;
  await page.route("**/api/**/unsubscribe", route => {
    if (route.request().method() === "GET") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ...action, attempt_status: status }) });
    writes++; status = "request_not_confirmed";
    return route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ code: "unsubscribe_not_confirmed" }) });
  });
  // Navigate the actual reader journey with the keyboard.
  async function tabTo(name: string) {
    for (let i = 0; i < 300; i++) {
      if (await page.getByRole("button", { name, exact: true }).evaluateAll(els => els.some(e => e === document.activeElement))) return;
      await page.keyboard.press("Tab");
    }
    throw new Error(`Could not tab to ${name}`);
  }
  // The fixture's first message is a button whose accessible name includes sender/subject.
  for (let i = 0; i < 300; i++) {
    if (await page.getByRole("button", { name: /Maya Chen/ }).evaluateAll(els => els.some(e => e === document.activeElement))) break;
    await page.keyboard.press("Tab");
  }
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Unsubscribe", exact: true })).toBeVisible();
  await tabTo("Unsubscribe"); await page.keyboard.press("Enter");
  const notice = page.locator(".dakia-toast-stack").getByRole("alert").filter({ hasText: "wasn’t confirmed" });
  await expect(notice).toBeInViewport({ ratio: 1 });
  expect((await notice.boundingBox())!.y).toBeGreaterThan(page.viewportSize()!.height / 2);
  await expect(page.locator(".unsubscribe [role=alert]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Unsubscribe", exact: true })).toBeFocused();
  await expect(page.getByRole("link", { name: /Open unsubscribe page/ })).toHaveCount(0);
  await page.screenshot({ path: `artifacts/unsubscribe-unconfirmed-${dark}-${narrow}.png`, animations: "disabled" });
  await tabTo("Review unsubscribe page"); await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const link = dialog.getByRole("link", { name: /Open unsubscribe page/ });
  await expect(link).toHaveAttribute("href", action.url);
  await expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(dialog).toContainText("may already have been processed");
  await expect(successNotice(page)).toHaveCount(0);
  expect(await dialog.evaluate(e => e.contains(document.activeElement))).toBe(true);
  await page.screenshot({ path: `artifacts/substack-fallback-${dark}-${narrow}.png`, animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Review unsubscribe page" })).toBeFocused();
  await page.reload();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Review unsubscribe page" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Unsubscribe", exact: true })).toBeVisible();
  await tabTo("Unsubscribe"); await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  expect(writes).toBe(1);
});
