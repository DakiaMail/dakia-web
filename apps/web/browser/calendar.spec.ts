import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { accounts, content, page as mail } from "./fixtures";
const body = "Interview reminder\n\nLocation\nhttps://meet.example.invalid/fixture-room\n\nDecember 4, 2026\n• 12:00–12:30 (Europe/Tallinn)";
const invite = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:CANCEL\r\nBEGIN:VEVENT\r\nUID:fixture@example.invalid\r\nSEQUENCE:2\r\nDTSTAMP:20261201T090000Z\r\nDTSTART:20261204T100000Z\r\nDTEND:20261204T103000Z\r\nSUMMARY:Fixture interview\r\nORGANIZER:mailto:host@example.invalid\r\nATTENDEE:mailto:guest@example.invalid\r\nRRULE:FREQ=WEEKLY\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
async function fixture(page: Page, kind: "body" | "invite" | "plain" = "body") {
  const message = { ...mail.rows[0], subject: "Fixture interview", unread: false };
  const writes: string[] = [], external: string[] = [];
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") { external.push(url.href); return route.abort(); }
    return route.fallback();
  });
  await page.route("**/api/**", async route => {
    const req=route.request(), path=new URL(req.url()).pathname;
    if (req.method() !== "GET") writes.push(path);
    const respond = (json: unknown) => route.fulfill({ json });
    if (path === "/api/session") return respond({user_id:"calendar-fixture",csrf_token:"synthetic"});
    if (path === "/api/accounts") return respond(accounts);
    if (path.endsWith("/events")) return route.fulfill({contentType:"text/event-stream",body:": ready\n\n"});
    if (path === "/api/search" || path.endsWith("/messages")) return respond({...mail,rows:[message],pending:false});
    if (path.endsWith("/conversation")) return respond({rows:[message],continuation:null,complete:true});
    if (path.endsWith("/thread-counts")) return respond({[message.id]:1});
    if (path.endsWith(`/messages/${message.id}`)) return respond({...content,message,text:kind === "body" ? body : kind === "plain" ? "A regular message without an event." : "",html:kind === "invite" ? "<p>Invitation</p>" : "",attachments:[],calendar_sources:kind === "invite" ? [{source:"Inline calendar",text:invite},{source:"Attached calendar",text:invite}] : []});
    if (path.endsWith("/operations")) return respond({...req.postDataJSON(),status:"applied",revision:2});
    if (path.endsWith("/mailbox-counts")) return respond({starred:0,attention:0});
    if (path.endsWith("/unsubscribe")) return respond(null);
    return respond([]);
  });
  await page.goto("/");
  await page.locator(".message-open").first().focus(); await page.keyboard.press("Enter");
  await expect(page.getByRole("button",{name:"More message actions"})).toBeVisible();
  await expect(page.locator(".conversation-body iframe")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return {writes,external};
}
for (const layout of [{width:1480,height:980,theme:"light"},{width:390,height:640,theme:"dark"}]) test(`body reminder keyboard review and guest-free export ${layout.width}`, async ({page}, info) => {
  await page.setViewportSize(layout);
  await page.addInitScript(theme=>localStorage.setItem("dakia-theme",theme),layout.theme);
  const state=await fixture(page);
  await expect(page.getByText("Event found",{exact:true})).toBeVisible();
  const more=page.getByRole("button",{name:"More message actions"});
  await more.focus(); await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem",{name:"Add to calendar"})).toBeVisible();
  await page.screenshot({path:info.outputPath("message-menu.png")});
  // Select by keyboard name so other message actions can be added or reordered.
  await page.keyboard.press("a");
  await expect(page.getByRole("menuitem",{name:"Add to calendar",exact:true})).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog=page.getByRole("dialog",{name:"Review calendar event"}); await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox",{name:"Title",exact:true})).toBeFocused();
  await expect(dialog.getByLabel("Time zone (IANA)")).toHaveValue("Europe/Tallinn");
  await expect(dialog.getByLabel("Start",{exact:true})).toHaveValue("2026-12-04T12:00");
  await expect(dialog.getByLabel("Meeting link")).toHaveValue("https://meet.example.invalid/fixture-room");
  await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.type("Edited fixture interview r");
  await expect(dialog.getByLabel("Title",{exact:true})).toHaveValue("Edited fixture interview r");
  const google=dialog.getByRole("link",{name:"Open in Google Calendar"});
  const target=new URL((await google.getAttribute("href"))!); expect(target.origin).toBe("https://calendar.google.com"); expect(target.searchParams.get("dates")).toBe("20261204T100000Z/20261204T103000Z"); expect(target.searchParams.has("add")).toBe(false);
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.waitForTimeout(200); // Capture the settled dialog, after its entrance animation.
  await page.screenshot({path:info.outputPath("review-top.png")});
  // Tab through the complete form and details to the export; never use pointer activation.
  for (let i=0;i<30;i++) { if (await dialog.getByRole("button",{name:"Download ICS",exact:true}).evaluate(el=>el===document.activeElement)) break; await page.keyboard.press("Tab"); }
  await expect(dialog.getByRole("button",{name:"Download ICS",exact:true})).toBeFocused();
  const download=page.waitForEvent("download"); await page.keyboard.press("Enter");
  const downloaded=await download; const text=await readFile((await downloaded.path())!,"utf8");
  expect(text).toContain("DTSTART:20261204T100000Z"); expect(text).not.toMatch(/^ATTENDEE:|^ORGANIZER:|^METHOD:/m);
  await expect(dialog.getByText(/Downloaded ICS. Import/)).toBeVisible();
  await page.screenshot({path:info.outputPath("review-export.png")});
  await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0); await expect(more).toBeFocused();
  expect(state.writes).toEqual([]); expect(state.external).toEqual([]);
  await page.reload(); await expect(page.locator(".app")).toBeVisible();
  await expect(page.getByRole("button",{name:"More message actions"})).toBeVisible();
  await page.getByRole("button",{name:"Review calendar event"}).click(); await expect(page.getByLabel("Title",{exact:true})).toHaveValue("Fixture interview");
  await expect(page.getByText(/Repeated exports may create duplicates/)).toBeVisible();
});
test("cancelled recurring equivalent MIME sources require deliberate confirmation and retain original", async ({page}, info) => {
  const state=await fixture(page,"invite"); await expect(page.getByText("Event found",{exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"More message actions"}).click();
  // Flush the composited portal over the sandboxed body iframe before pointer input.
  await page.getByRole("menu",{name:"Message actions",exact:true}).screenshot({path:info.outputPath("calendar-menu.png")});
  await page.getByRole("menuitem",{name:"Add to calendar"}).click();
  const dialog=page.getByRole("dialog"); await expect(dialog.getByText(/This invite is cancelled/)).toBeVisible();
  await expect(dialog.getByLabel("Event or invite revision")).toHaveCount(0);
  await expect(dialog.getByRole("button",{name:"Download ICS",exact:true})).toBeDisabled();
  await dialog.getByText("Source and original invite").click(); await expect(dialog.getByText("Inline calendar · Attached calendar")).toBeVisible();
  const download=page.waitForEvent("download"); await dialog.getByRole("button",{name:"Download original invite",exact:true}).click();
  expect(await readFile((await (await download).path())!,"utf8")).toBe(invite);
  await page.screenshot({path:info.outputPath("original-invite.png")});
  await dialog.getByRole("checkbox",{name:/I reviewed the warnings/}).check(); await expect(dialog.getByRole("button",{name:"Download ICS",exact:true})).toBeEnabled();
  expect(state.external).toEqual([]); expect(state.writes).toEqual([]);
});
test("ordinary message keeps existing reading behavior and always offers manual entry", async ({page}, info) => {
  page.on("pageerror", error=>{ throw error; });
  const state=await fixture(page,"plain"); await expect(page.getByText("Event found",{exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"More message actions"}).click();
  // Flush the composited portal over the sandboxed body iframe before pointer input.
  await page.getByRole("menu",{name:"Message actions",exact:true}).screenshot({path:info.outputPath("calendar-menu.png")});
  await page.getByRole("menuitem",{name:"Add to calendar"}).click();
  await expect(page.getByRole("dialog")).toBeVisible(); await expect(page.getByText(/No complete event was detected/)).toBeVisible();
  await expect(page.getByRole("button",{name:"Download ICS",exact:true})).toBeDisabled();
  await page.waitForTimeout(200);
  await page.screenshot({path:info.outputPath("manual-event.png")});
  expect(state.writes).toEqual([]); expect(state.external).toEqual([]);
});
