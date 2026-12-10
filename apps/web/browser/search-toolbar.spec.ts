import { selectAccount } from "./fixtures";
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { accounts, content, page as mail } from "./fixtures";

async function fixture(page: Page, theme = "light", withAttention = false) {
  const searches: string[] = [], suggestions: string[] = [], writes: string[] = [];
  await page.addInitScript(theme => !localStorage.getItem("dakia-theme") && localStorage.setItem("dakia-theme", theme), theme);
  const rows = mail.rows.slice(0, 5).map((row, index) => ({ ...row, unread: false, subject: index === 2 ? "Launch checklist" : row.subject }));
  if (withAttention) for (const row of rows) {
    row.received_at = new Date(Date.now() - 60_000).toISOString();
    row.classification = { kind: "personal", status: "ready", types: [], details: [], attention: [{ label: "Review needed", expires_at: null }], attention_override: null, source: "automatic", policy_revision: "fixture" };
  }
  await page.route("**/api/**", route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (request.method() !== "GET") writes.push(path);
    const respond = (json: unknown) => route.fulfill({ json });
    if (path === "/api/session") return respond({ user_id: "search-toolbar-fixture", csrf_token: "synthetic" });
    if (path === "/api/accounts") return respond(accounts);
    if (path.endsWith("/mailbox-counts")) return respond({ starred: 0, attention: withAttention ? rows.length : 0 });
    if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" });
    if (path.endsWith("/conversation")) return respond({ rows: [rows[0]], continuation: null, complete: true });
    if (path.includes("/messages/") && !path.endsWith("/messages")) return respond({ ...content, message: rows[0] });
    if (path === "/api/search" || path.endsWith("/messages")) {
      if (url.searchParams.get("suggest")) {
        const query = url.searchParams.get("q") || ""; suggestions.push(query);
        const term = query.split(" ")[0].toLocaleLowerCase();
        return respond({ ...mail, rows: rows.filter(row => `${row.subject} ${row.sender.name} ${row.sender.email}`.toLocaleLowerCase().includes(term)), continuation: null, pending: false });
      }
      else searches.push(url.searchParams.get("q") || "");
      return respond({ ...mail, rows, continuation: null, pending: false });
    }
    return respond([]);
  });
  await page.goto("/");
  await expect(page.locator(".message-open").first()).toBeVisible();
  return { searches, suggestions, writes };
}

test("search filters stays in place during a held click", async ({ page }) => {
  await fixture(page);
  const trigger = page.getByRole("button", { name: "Search filters", exact: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const before = (await trigger.boundingBox())!;
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    expect(await trigger.boundingBox()).toEqual(before);
    await page.mouse.up();
    await page.getByRole("button", { name: "Close search filters" }).click();
  }
});

for (const theme of ["light", "dark"]) {
  test(`settings and compose use consistent controls in ${theme} mode`, async ({ page }) => {
    await fixture(page, theme);
    const compose = page.getByRole("button", { name: "Compose", exact: true });
    const color = await compose.evaluate(button => getComputedStyle(button).backgroundColor);
    const radius = await compose.evaluate(button => getComputedStyle(button).getPropertyValue("--ui-icon-button-radius").trim());
    const controlRadius = await compose.evaluate(button => getComputedStyle(button).getPropertyValue("--ui-control-radius").trim());
    const automated = page.getByRole("tab", { name: "Automated", exact: true });
    await automated.click();
    await expect(automated).toHaveCSS("border-radius", controlRadius);
    const category = page.getByRole("button", { name: "Transactions", exact: true });
    await category.click();
    await expect(category).toHaveCSS("border-radius", controlRadius);
    await expect(compose).toHaveCSS("border-radius", radius);
    const settings = page.getByRole("button", { name: "Settings", exact: true });
    await settings.click();
    const reference = page.getByRole("button", { name: "Mailbox settings", exact: true }).first();
    const secondary = await page.getByRole("button", { name: "Keyboard shortcuts", exact: true }).evaluate(button => {
      const style = getComputedStyle(button);
      return { height: style.height, padding: style.padding, backgroundColor: style.backgroundColor, color: style.color };
    });
    await expect(reference).toHaveCSS("background-color", secondary.backgroundColor);
    await expect(reference).toHaveCSS("padding", "0px");
    await expect(reference).toHaveCSS("border-radius", radius);
    await reference.click();
    const save = page.getByRole("button", { name: "Save settings", exact: true });
    await expect(save).toHaveCSS("height", secondary.height);
    await expect(save).toHaveCSS("border-radius", controlRadius);
    await expect(save).toHaveCSS("padding", secondary.padding);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.goBack();
    await compose.click();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toHaveCSS("background-color", color);
  });
}

for (const theme of ["light", "dark"]) for (const width of [1480, 900, 390, 320]) {
  test(`toolbar keyboard and filters ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 900 ? 600 : 980 });
    const requests = await fixture(page, theme);
    const input = page.getByRole("combobox", { name: "Search all mail" });
    await expect(input).toHaveCount(1);
    await expect(page.locator(".sidebar [role=search]")).toHaveCount(0);
    await page.locator(".mailbox").focus(); await page.keyboard.press("/");
    await expect(input).toBeFocused();
    const before = requests.searches.length;
    await input.fill("launch");
    await expect(page.getByRole("option", { name: /A few thoughts on the launch/ })).toBeVisible();
    expect(requests.suggestions).toContain("launch");
    expect(requests.searches.slice(before).filter(query => query === "launch")).toEqual([]);
    await input.press("ArrowDown");
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("aria-activedescendant", /.+/);
    await input.press("Escape");
    await expect(page.getByRole("listbox", { name: "Search suggestions" })).toHaveCount(0);
    await expect(input).toHaveValue("launch"); await expect(input).toBeFocused();
    await input.press("Enter");
    await expect.poll(() => requests.searches.includes("launch")).toBe(true);
    const back = page.getByRole("button", { name: "Back to inbox", exact: true });
    if (width <= 900) await expect(back).toBeVisible();
    else {
      await expect(back).toBeHidden();
      await expect(page.getByRole("group", { name: "Applied search filters" })).toBeHidden();
    }
    await expect(input).toBeFocused();
    await page.getByRole("button", { name: "Search filters", exact: true }).focus(); await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Search filters", exact: true });
    await expect(dialog).toHaveCSS("opacity", "1");
    await expect(dialog.getByRole("textbox", { name: "Find a filter" })).toBeFocused();
    await expect(dialog).toHaveCSS("width", "240px");
    await expect(dialog.getByRole("button", { name: "From", exact: true })).toHaveCSS("height", width <= 600 ? "44px" : "28px");
    await page.screenshot({ animations: "disabled", path: `artifacts/search-toolbar/filters-${theme}-${width}.png` });
    await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Search filters", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCSS("opacity", "1");
    await expect(dialog.getByRole("textbox", { name: "Find a filter" })).toBeFocused();
    await dialog.getByRole("textbox", { name: "Find a filter" }).fill("status");
    await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
    await page.screenshot({ animations: "disabled", path: `artifacts/search-toolbar/editor-${theme}-${width}.png` });
    const status = dialog.getByRole("combobox", { name: "Status" });
    await status.click();
    expect(await status.evaluate(el => ({
      open: el.matches(":open"),
      appearance: getComputedStyle(el, "::picker(select)").appearance,
      radius: getComputedStyle(el, "::picker(select)").borderRadius,
      shadow: getComputedStyle(el, "::picker(select)").boxShadow,
    }))).toMatchObject({ open: true, appearance: "base-select", radius: "10px", shadow: expect.not.stringMatching(/^none$/) });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("combobox", { name: "Status" }).focus();
    await dialog.getByRole("combobox", { name: "Status" }).selectOption("unread");
    await expect(dialog.getByRole("combobox", { name: "Status" })).toBeFocused();
    await page.keyboard.press("Tab"); await expect(dialog.getByRole("button", { name: "Apply filter" })).toBeFocused(); await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => requests.searches.some(query => query === "launch is:unread")).toBe(true);
    await expect(input).toHaveValue("launch");
    await expect(page.getByRole("button", { name: "Remove Unread filter" })).toBeVisible();
    if (width <= 600) {
      const clear = (await page.getByRole("button", { name: "Clear filters", exact: true }).boundingBox())!;
      expect(clear.x + clear.width).toBeLessThanOrEqual(width);
    }
    await expect(page.getByRole("button", { name: "Search filters", exact: true })).toBeFocused();
    await page.screenshot({ animations: "disabled", path: `artifacts/search-toolbar/results-${theme}-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("button", { name: "Remove Unread filter" }).focus(); await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Remove Unread filter" })).toHaveCount(0);
    await expect(input).toHaveValue("launch");
    await selectAccount(page, "work");
    await expect(input).toHaveValue("launch");
    await expect(page.locator('nav[aria-label="Accounts"] button.selected')).toHaveText(/Work/);
    await (width <= 900 ? back : page.getByRole("button", { name: "Clear search text" })).press("Enter");
    await expect(input).toHaveValue("");
    if (width > 900) {
      await expect(input).toBeFocused();
      await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toHaveCount(1);
    }
    await input.fill("launch");
    await expect(page.getByRole("option", { name: /A few thoughts on the launch/ })).toBeVisible();
    await page.screenshot({ animations: "disabled", path: `artifacts/search-toolbar/autocomplete-${theme}-${width}.png` });
    expect(requests.writes).toEqual([]);
  });
}

test.beforeEach(() => mkdirSync("artifacts/search-toolbar", { recursive: true }));

test("native keys, explicit message choice, and theme persistence", async ({ page }) => {
  const requests = await fixture(page);
  const input = page.getByRole("combobox", { name: "Search all mail" });
  await input.fill("launch"); await expect(page.getByRole("option", { name: /A few thoughts on the launch/ })).toBeVisible();
  const untouched = await input.evaluate(element => {
    for (const modifiers of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }]) {
      for (const key of ["Enter", "Escape", "ArrowDown"]) {
        if (!element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }))) return false;
      }
    }
    return true;
  });
  expect(untouched).toBe(true);
  await input.press("ArrowUp"); await input.press("Enter");
  await expect(page.locator(".conversation-message")).toBeVisible();
  expect(requests.writes).toEqual([]);
  await page.getByRole("button", { name: "Dakia menu" }).click();
  await page.getByRole("menuitem", { name: "Dark theme", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload(); await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

for (const theme of ["light", "dark"]) test(`filter edits and short viewport ${theme}`, async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 400 });
  const requests = await fixture(page, theme);
  await page.getByRole("button", { name: "Search filters", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Search filters", exact: true });
  await expect(dialog.getByRole("textbox", { name: "Find a filter" })).toBeFocused();
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.y).toBeGreaterThanOrEqual(0); expect(bounds.y + bounds.height).toBeLessThanOrEqual(400);
  await dialog.getByRole("button", { name: "From", exact: true }).click();
  await dialog.getByRole("textbox", { name: "From", exact: true }).fill("sender@example.org");
  await dialog.getByRole("button", { name: "Apply filter" }).click();
  await expect.poll(() => requests.searches.includes("from:sender@example.org")).toBe(true);
  const edit = page.getByRole("button", { name: "Edit From sender@example.org filter" });
  await edit.focus(); await page.keyboard.press("Enter");
  await expect(dialog.getByRole("textbox", { name: "From", exact: true })).toBeFocused();
  await expect(dialog.getByRole("textbox", { name: "From", exact: true })).toHaveValue("sender@example.org");
  await page.keyboard.press("Escape"); await expect(edit).toBeFocused();
  await page.getByRole("combobox", { name: "Search all mail" }).fill("launch");
  await page.getByRole("button", { name: "Clear search text" }).click();
  await expect(edit).toBeVisible();
  await page.getByRole("button", { name: "Clear filters", exact: true }).click();
  await expect(edit).toHaveCount(0);
  const search = page.getByRole("combobox", { name: "Search all mail" });
  await search.fill('subject:"First phrase"'); await search.press("Enter");
  await search.fill('subject:"Second phrase"'); await search.press("Enter");
  await expect.poll(() => requests.searches.includes('subject:"Second phrase"')).toBe(true);
  await expect(page.getByRole("button", { name: "Edit Subject Second phrase filter" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit Subject First phrase filter" })).toHaveCount(0);
  expect(requests.writes).toEqual([]);
});

test("autocomplete reserves people for matching names and filter selection returns to its value", async ({ page }) => {
  await fixture(page);
  const input = page.getByRole("combobox", { name: "Search all mail" });
  await input.fill("launch");
  await expect(page.getByRole("option", { name: /A few thoughts on the launch/ })).toBeVisible();
  await expect(page.getByText("People", { exact: true })).toHaveCount(0);
  await input.fill("Maya");
  const person = page.getByRole("option", { name: /^Maya Chen, sender0@example.org$/ });
  await expect(person).toBeVisible();
  await input.press("Escape");
  await page.getByRole("button", { name: "Search filters", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Search filters", exact: true });
  await dialog.getByRole("textbox", { name: "Find a filter" }).fill("subject");
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
  await expect(dialog.getByRole("textbox", { name: "Subject", exact: true })).toBeFocused();
  await dialog.getByRole("button", { name: "Back to filter types" }).click();
  await expect(dialog.getByRole("textbox", { name: "Find a filter" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Search filters", exact: true })).toBeFocused();
});

for (const theme of ["light", "dark"]) for (const width of [320, 390]) {
  test(`mobile hierarchy, attention disclosure and focus ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 560 });
    await fixture(page, theme, true);
    const input = page.getByRole("combobox", { name: "Search all mail" });
    const filters = page.getByRole("button", { name: "Search filters", exact: true });
    const toggle = page.getByRole("button", { name: "Needs attention 5", exact: true });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".attention-open").first()).toBeHidden();
    expect((await page.locator(".message-list").boundingBox())!.y).toBeLessThanOrEqual(160);
    await expect(page.getByRole("combobox", { name: "Account filter" })).toHaveCount(0);
    expect((await page.locator(".mail-search-toolbar").boundingBox())!.height).toBeLessThanOrEqual(64);
    await input.focus(); await page.keyboard.press("Tab"); await expect(filters).toBeFocused();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Search filters", exact: true });
    await expect(dialog.getByRole("textbox", { name: "Find a filter" })).toBeFocused();
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(560);
    await page.keyboard.press("Escape"); await expect(filters).toBeFocused();
    await toggle.focus(); await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".attention-open").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "View all attention items" })).toBeVisible();
    await page.keyboard.press("Enter"); await expect(page.locator(".attention-open").first()).toBeHidden();
    await page.setViewportSize({ width: 1480, height: 980 });
    await expect(toggle).toBeVisible(); await expect(page.locator(".attention-open").first()).toBeHidden();
    await expect(page.getByRole("heading", { name: "Select a message", exact: true })).toBeVisible();
    await page.screenshot({path: `artifacts/search-toolbar/desktop-compact-inbox-${theme}-${width}.png`, animations: "disabled"});
    await toggle.focus(); await page.keyboard.press("Space");
    await expect(toggle).toBeFocused(); await expect(page.locator(".attention-open").first()).toBeVisible();
    await page.keyboard.press("Space"); await expect(page.locator(".attention-open").first()).toBeHidden();
    await page.setViewportSize({ width, height: 560 });
    await selectAccount(page, accounts[0].id);
    await expect(page.locator('nav[aria-label="Accounts"] button.selected')).toContainText(accounts[0].display_name);
    await expect(page.locator(".mailbox")).toBeFocused();
    await page.getByRole("tab", { name: "Automated", exact: true }).click(); await page.reload();
    await expect(page.getByRole("tab", { name: "Automated", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `artifacts/search-toolbar/mobile-inbox-${theme}-${width}.png` });
  });
}

for (const [theme, width] of [["light", 390], ["dark", 1480]] as const) {
  test(`compact workspace account controls ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 600 ? 560 : 980 });
    await fixture(page, theme);
    if (width < 600) await page.getByRole("button", { name: "Open navigation", exact: true }).press("Enter");
    await page.getByRole("button", { name: "Settings", exact: true }).press("Enter");
    const workspace = page.getByRole("main", { name: "Settings" });
    await expect(workspace.getByRole("heading", { name: "Email accounts", exact: true })).toBeFocused();
    const account = workspace.getByRole("article", { name: "Work" });
    await expect(account).toContainText("alex@example.com · Connected");
    const settings = account.getByRole("button", { name: "Mailbox settings" });
    await settings.focus();
    await page.keyboard.press("Tab");
    await expect(account.getByRole("button", { name: "Remove account" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(settings).toBeFocused();
    await page.screenshot({path: `artifacts/search-toolbar/compact-workspace-${theme}-${width}.png`, animations: "disabled"});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (width < 600) await workspace.getByRole("button", { name: "Open navigation" }).press("Enter");
    await page.getByRole("button", { name: "Unified inbox", exact: true }).press("Enter");
    await expect(page.getByRole("region", { name: "Messages", exact: true })).toBeVisible();
  });
}
