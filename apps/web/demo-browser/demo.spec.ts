import { test, expect, type Page } from "@playwright/test";

async function tabTo(page: Page, name: string) {
  for (let i = 0; i < 350; i++) {
    if (await page.evaluate(name => {
      const element = document.activeElement;
      return element?.getAttribute("aria-label") === name || element?.textContent?.trim() === name;
    }, name)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Could not reach ${name} with Tab`);
}

test("shows one shared tooltip on hover and keyboard focus", async ({ page }) => {
  await page.goto("/");
  const refresh = page.getByRole("button", { name: "Refresh mail", exact: true });
  const tooltip = page.getByRole("tooltip", { name: "Refresh mail", exact: true });
  await refresh.hover();
  await expect(tooltip).toHaveCount(1);
  await expect(refresh).not.toHaveAttribute("title");
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);

  await tabTo(page, "Refresh mail");
  await expect(refresh).toBeFocused();
  await expect(tooltip).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  await expect(refresh).toBeFocused();
});

test("keyboard compose, send, persistence, reset, and isolated visitors without API traffic", async ({ page, browser, baseURL }) => {
  const requests: string[] = [];
  const origin = new URL(baseURL!).origin;
  page.on("request", req => { if (/\/api\/|\/auth\//.test(req.url()) || !req.url().startsWith(origin)) requests.push(req.url()); });
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Messages", exact: true })).toBeVisible();
  await expect(page.getByText("Demo. No real mail is sent.", { exact: true })).toHaveCount(0);
  await tabTo(page, "Compose"); await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "New message" });
  await expect(dialog).toBeVisible();
  await tabTo(page, "To");
  await page.keyboard.type("friend@example.invalid");
  await tabTo(page, "Subject");
  await page.keyboard.type("A note from the keyboard");
  const message = dialog.getByRole("textbox", { name: "Message", exact: true });
  await page.keyboard.press("Tab");
  await expect(message).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("textbox", { name: "Subject" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(message).toBeFocused();
  await page.keyboard.type("Everything stays in this browser.");
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Bold" })).toBeFocused();
  await tabTo(page, "Send");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  const sentToast = page.locator(".dakia-toast").filter({ has: page.getByRole("status").filter({ hasText: /^Sent$/ }) });
  await expect(sentToast).toBeVisible({ timeout: 16000 });
  await expect(sentToast).toHaveAttribute("data-tone", "success");
  const dismiss = sentToast.getByRole("button", { name: "Dismiss send status" });
  const labelBounds = (await sentToast.getByRole("status").boundingBox())!;
  const dismissBounds = (await dismiss.boundingBox())!;
  const cardBounds = (await sentToast.boundingBox())!;
  expect(dismissBounds.x).toBeGreaterThan(labelBounds.x);
  expect(Math.abs((dismissBounds.y + dismissBounds.height / 2) - (labelBounds.y + labelBounds.height / 2))).toBeLessThan(2);
  expect(cardBounds.width).toBeLessThan(200);
  await expect(page.getByRole("button", { name: "Compose", exact: true })).toBeFocused();
  await tabTo(page, "Dismiss send status"); await page.keyboard.press("Enter");
  await expect(sentToast).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Messages" })).toBeFocused();
  await tabTo(page, "Sent"); await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /A note from the keyboard/ })).toBeVisible();
  await page.reload();
  await page.getByRole("navigation", { name: "Mailboxes" }).getByRole("button", { name: "Sent", exact: true }).click();
  await expect(page.getByRole("button", { name: /A note from the keyboard/ })).toBeVisible();
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await otherPage.goto(page.url());
  await otherPage.getByRole("navigation", { name: "Mailboxes" }).getByRole("button", { name: "Sent", exact: true }).click();
  await expect(otherPage.getByRole("button", { name: /A note from the keyboard/ })).toHaveCount(0);
  await other.close();
  await page.goto("/?reset=1");
  await expect(page.getByRole("region", { name: "Messages", exact: true })).toBeVisible();
  expect(page.url()).not.toContain("reset=");
  await page.getByRole("navigation", { name: "Mailboxes" }).getByRole("button", { name: "Sent", exact: true }).click();
  await expect(page.getByRole("button", { name: /A note from the keyboard/ })).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("local search, reading, download, translation, unsubscribe, and blocked external actions", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", req => { if (/\/api\/|\/auth\//.test(req.url())) requests.push(req.url()); });
  await page.goto("/");
  const search = page.getByRole("combobox", { name: "Search all mail" });
  await search.fill('subject:"Les maquettes"'); await search.press("Enter");
  await page.getByRole("region", { name: "Messages", exact: true }).getByRole("button", { name: /Sofia Laurent/ }).first().click();
  await page.getByRole("button", { name: "Translate to English", exact: true }).click();
  await expect(page.getByRole("button", { name: "Show original", exact: true })).toBeVisible();
  await expect(page.frameLocator('iframe[title="Translated message"]').locator("body")).toContainText("new designs");
  await search.fill('subject:"A slower kind"'); await search.press("Enter");
  await page.getByRole("region", { name: "Messages", exact: true }).getByRole("button", { name: /The Reading Room/ }).first().click();
  await page.getByRole("region", { name: "Reading pane", exact: true }).getByRole("button", { name: "Unsubscribe", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Unsubscribe request sent" })).toBeVisible();
  await page.getByRole("button", { name: "Dismiss unsubscribe notification" }).click();
  await search.fill('subject:"A few thoughts"'); await search.press("Enter");
  await page.getByRole("region", { name: "Messages", exact: true }).getByRole("button", { name: /Maya Chen/ }).first().click();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: /Launch review.txt/ }).click();
  expect((await download).suggestedFilename()).toBe("Launch review.txt");
  const results = await page.evaluate(async () => {
    const paths = ["/api/new-route", "/api/accounts/gmail/start", "/api/push/subscriptions", "/auth/login", "https://example.invalid/send"];
    return Promise.all(paths.map(async path => (await fetch(path, { method: "POST", body: "{}" })).status));
  });
  expect(results.every(status => status >= 400)).toBe(true);
  expect(requests).toEqual([]);
});

test("keyboard workspace settings persist and notifications never request permission", async ({ page }) => {
  await page.goto("/");
  await tabTo(page, "Settings"); await page.keyboard.press("Enter");
  await expect(page.getByRole("main", { name: "Settings", exact: true })).toBeVisible();
  await tabTo(page, "Mailbox settings"); await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Mailbox settings: Work" });
  await expect(dialog).toBeVisible();
  const archiveFolder = dialog.getByRole("combobox", { name: "Archive folder", exact: true });
  await expect(archiveFolder).toBeEnabled();
  for (let i = 0; i < 350 && !(await archiveFolder.evaluate(el => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(archiveFolder).toBeFocused();
  await page.keyboard.press("p");
  await expect(archiveFolder).toHaveValue("Projects");
  await tabTo(page, "Save settings"); await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Mailbox settings", exact: true }).first()).toBeFocused();
  await page.reload();
  await tabTo(page, "Settings"); await page.keyboard.press("Enter");
  await tabTo(page, "Mailbox settings"); await page.keyboard.press("Enter");
  await expect(page.getByRole("combobox", { name: "Archive folder" })).toHaveValue("Projects");
  await page.keyboard.press("Escape");
  await page.evaluate(() => { Notification.requestPermission = () => { throw new Error("Permission prompt was called"); }; });
  const notifications = page.getByRole("region", { name: "Notifications", exact: true });
  await expect(notifications.getByRole("button", { name: "Enable notifications" })).toHaveCount(0);
  await expect(notifications.getByRole("status")).toContainText("Notifications aren’t available in the demo.");
});

for (const theme of ["light", "dark"] as const) {
  for (const viewport of [{ width: 1480, height: 980 }, { width: 390, height: 640 }, { width: 980, height: 480 }]) {
    test(`shared app screens ${theme} ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.addInitScript(theme => localStorage.setItem("dakia-theme", theme), theme);
      await page.goto("/");
      await expect(page.getByRole("region", { name: "Messages", exact: true })).toBeVisible();
      await expect(page.locator("body")).not.toContainText("Sent in demo");
      await page.screenshot({ path: `artifacts/demo/inbox-${theme}-${viewport.width}.png`, fullPage: true, animations: "disabled" });
      await page.keyboard.press("c");
      await expect(page.getByRole("dialog", { name: "New message" })).toBeVisible();
      await page.screenshot({ path: `artifacts/demo/composer-${theme}-${viewport.width}.png`, fullPage: true, animations: "disabled" });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });
  }
}
