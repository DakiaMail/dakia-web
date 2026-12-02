import ICAL from "ical.js";
import { Temporal } from "@js-temporal/polyfill";
import type { MessageContent } from "@dakia/api-types";

export type Candidate = {
  title: string; start: string; end: string; zone: string; allDay: boolean;
  location: string; url: string; description: string;
  sources: string[]; evidence: string; warnings: string[];
  originals: { text: string; source: string }[];
  recurring: boolean; cancelled: boolean; invite: boolean; identity: string;
};
export const emptyCandidate = (title = ""): Candidate => ({ title: title.slice(0, 300), start: "", end: "", zone: "", allDay: false,
  location: "", url: "", description: "", sources: ["Manual draft"], evidence: "", warnings: [], originals: [], recurring: false, cancelled: false, invite: false, identity: "manual" });
const LIMIT = 64 * 1024;
const clean = (value: unknown, max = 2000) => typeof value === "string" ? value.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").slice(0, max) : "";
export function safeUrl(value: string): string {
  if (!value || value.length > 2000 || /[\s\x00-\x1f\x7f]/.test(value)) return "";
  try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password ? u.href : ""; } catch { return ""; }
}
function dateValue(property: ICAL.Property | null): { value: string; zone: string; allDay: boolean } {
  if (!property) return { value: "", zone: "", allDay: false };
  const raw = property.jCal[3];
  if (typeof raw !== "string" || !["date", "date-time"].includes(property.type)) throw Error("Invalid calendar date type");
  // ICAL.Time normalizes impossible dates. Validate the unnormalized jCal value first.
  if (property.type === "date") Temporal.PlainDate.from(raw);
  else Temporal.PlainDateTime.from(raw.replace(/Z$/, ""));
  const time = property.getFirstValue() as ICAL.Time;
  if (!time || typeof time.toString !== "function" || !Number.isInteger(time.year)) throw Error("Invalid calendar date");
  const value = time.toString();
  return { value: value.replace(/Z$/, ""), zone: value.endsWith("Z") ? "UTC" : clean(property.getParameter("tzid"), 100), allDay: time.isDate };
}
function parseCalendar(text: string, source: string): Candidate[] {
  if (!text || new TextEncoder().encode(text).length > LIMIT) throw Error("Calendar input is empty or too large");
  // Bound parser work and nesting before handing the data to the RFC parser.
  const lines = text.split(/\r?\n/);
  if (lines.length > 3000 || lines.some(l => l.length > 8192)) throw Error("Calendar input limits exceeded");
  let depth = 0, events = 0;
  for (const l of lines) {
    if (/^BEGIN:/i.test(l)) { if (++depth > 4) throw Error("Calendar nesting limit exceeded"); if (/^BEGIN:VEVENT$/i.test(l) && ++events > 12) throw Error("Too many events"); }
    if (/^END:/i.test(l) && --depth < 0) throw Error("Malformed calendar");
  }
  if (depth !== 0) throw Error("Malformed calendar");
  const root = new ICAL.Component(ICAL.parse(text));
  if (root.name !== "vcalendar") throw Error("Expected VCALENDAR");
  const method = String(root.getFirstPropertyValue("method") || "").toUpperCase();
  const components = root.getAllSubcomponents("vevent");
  if (!components.length || components.length > 12) throw Error("No supported calendar events");
  return components.map(event => {
    const get = (name: string, max?: number) => clean(String(event.getFirstPropertyValue(name) ?? ""), max);
    const start = dateValue(event.getFirstProperty("dtstart"));
    const end = dateValue(event.getFirstProperty("dtend"));
    const draft = emptyCandidate(get("summary", 300));
    const warnings: string[] = [];
    let endValue = end.value;
    if (!start.value) warnings.push("Start date is missing.");
    if (!end.value) warnings.push("End date is missing; enter it before exporting.");
    if (!start.allDay && !start.zone) warnings.push("Floating time: choose an IANA time zone.");
    if (end.value && (start.zone !== end.zone || start.allDay !== end.allDay)) {
      try {
        if (start.allDay || end.allDay || !start.zone || !end.zone) throw Error("Mixed date conventions");
        endValue = Temporal.PlainDateTime.from(end.value).toZonedDateTime(end.zone, { disambiguation: "reject" })
          .withTimeZone(start.zone).toPlainDateTime().toString({ smallestUnit: "second" });
        warnings.push("End time was converted to the start time’s zone. Verify both original dates before copying.");
      } catch {
        endValue = "";
        warnings.push("Start and end use different time conventions. Enter the confirmed end in the selected zone.");
      }
    }
    const recurring = ["rrule", "rdate", "exdate", "recurrence-id"].some(p => event.hasProperty(p));
    const cancelled = method === "CANCEL" || get("status").toUpperCase() === "CANCELLED";
    if (recurring) warnings.push("Recurring invite or exception: use the original invite, or explicitly choose a single occurrence. Series rules are not copied.");
    if (cancelled) warnings.push("This invite is cancelled. Use the original invite; a personal copy requires explicit confirmation.");
    if (Number(get("sequence")) > 0) warnings.push(`Updated invite (sequence ${get("sequence", 20)}). An older message may be stale.`);
    if (method && !["REQUEST", "PUBLISH", "CANCEL"].includes(method)) warnings.push(`Scheduling message (${clean(method, 30)}); verify the original invitation.`);
    if (root.getAllSubcomponents("vtimezone").length) warnings.push("Embedded time-zone rules are not imported. Confirm the named IANA zone and dates.");
    const rawUrl = get("url");
    if (rawUrl && !safeUrl(rawUrl)) warnings.push("An unsafe or unsupported event link was omitted.");
    return { ...draft, title: draft.title, start: start.value, end: endValue, zone: start.zone, allDay: start.allDay,
      location: get("location", 500), description: get("description", 2000), url: safeUrl(rawUrl),
      sources: [source], evidence: `Invite: ${draft.title}\n${start.value} ${start.zone} – ${end.value} ${end.zone}\nOrganizer: ${get("organizer", 300) || "not specified"}\nSequence: ${get("sequence", 20) || "0"}; timestamp: ${get("dtstamp", 100) || "not specified"}`,
      warnings, originals: [{ text, source }], recurring, cancelled, invite: true,
      identity: [get("uid", 1000) || start.value, get("organizer", 300), get("recurrence-id", 100)].join("|") };
  });
}
const months = ["january","february","march","april","may","june","july","august","september","october","november","december"];
const datePattern = /\b(\d{4}-\d{2}-\d{2}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4})\b/gi;
const rangePattern = /\b(\d{1,2}:\d{2})\s*(am|pm)?\s*[–—-]\s*(\d{1,2}:\d{2})\s*(am|pm)?\b/gi;
function bodyCandidates(body: string, title: string): Candidate[] {
  const dates = [...body.matchAll(datePattern)], ranges = [...body.matchAll(rangePattern)];
  if (dates.length !== 1 || ranges.length !== 1) {
    const lines = body.split(/\n/).filter(l => [...l.matchAll(datePattern)].length === 1 && [...l.matchAll(rangePattern)].length === 1);
    if (lines.length > 1 && lines.length <= 12) return lines.flatMap(l => bodyCandidates(l, title));
    return [];
  }
  let date = dates[0][0];
  if (!/^\d{4}-/.test(date)) {
    const parts = date.replace(",", "").split(/\s+/);
    const month = months.indexOf((/^\d/.test(parts[0]) ? parts[1] : parts[0]).toLowerCase()) + 1;
    const day = /^\d/.test(parts[0]) ? parts[0] : parts[1];
    date = `${parts[2]}-${String(month).padStart(2,"0")}-${day.padStart(2,"0")}`;
  }
  const r = ranges[0];
  const clock = (s: string, suffix: string) => {
    const [h,m] = s.split(":").map(Number);
    if (m > 59 || h > (suffix ? 12 : 23) || (suffix && h < 1)) return "";
    return `${String(suffix ? h % 12 + (suffix.toLowerCase() === "pm" ? 12 : 0) : h).padStart(2,"0")}:${String(m).padStart(2,"0")}`;
  };
  const from = clock(r[1],r[2] || r[4] || ""), to = clock(r[3],r[4] || "");
  if (!from || !to) return [];
  const zones = [...new Set((body.match(/\b[A-Za-z_]+\/[A-Za-z0-9_+\-]+(?:\/[A-Za-z0-9_+\-]+)?\b/g) || []).filter(zone => { try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; } }))];
  const zone = zones.length === 1 ? zones[0] : /\bUTC\b/.test(body) ? "UTC" : "";
  const links = [...new Set((body.match(/https:\/\/[^\s<>"']+/g) || []).map(link => safeUrl(link.replace(/[).,;]+$/, ""))).filter(Boolean))];
  const candidate = emptyCandidate(title);
  return [{ ...candidate, start: `${date}T${from}`, end: `${date}T${to}`, zone,
    url: links.length === 1 ? links[0] : "",
    sources: ["Visible message body"], evidence: body.slice(0, 2000), identity: `${date}|${from}|${to}`,
    warnings: [...(zone ? [] : ["Time zone is missing or ambiguous. Choose an IANA zone; abbreviations are not assumed."]), ...(links.length > 1 ? ["Several visible links were found. Choose the correct meeting link manually."] : [])] }];
}
export function visibleBody(content: MessageContent): string {
  if (content.text.trim()) return content.text.slice(0, LIMIT);
  // Detached document: never render HTML or copy hidden metadata into the event.
  const template = document.createElement("template");
  template.innerHTML = content.html.slice(0, LIMIT);
  const doc = template.content;
  doc.querySelectorAll("script,style,template,head,img,iframe,object,link,meta,[hidden],[aria-hidden=true]").forEach(el => el.remove());
  doc.querySelectorAll("[style]").forEach(el => { if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.getAttribute("style") || "")) el.remove(); });
  doc.querySelectorAll("br,p,div,tr,li").forEach(el => el.append(document.createTextNode("\n")));
  doc.querySelectorAll("a[href]").forEach(el => { const link = safeUrl(el.getAttribute("href") || ""); if (link && el.textContent?.trim()) el.append(document.createTextNode(` ${link}`)); });
  return doc.textContent || "";
}
export function detectEvents(content: MessageContent): { candidates: Candidate[]; warnings: string[] } {
  const candidates: Candidate[] = [], warnings: string[] = [];
  for (const source of (content.calendar_sources || []).slice(0,5)) {
    try { candidates.push(...parseCalendar(source.text, source.source)); }
    catch { warnings.push(`${source.source}: could not safely read this calendar. Review the original message.`); }
  }
  const body = visibleBody(content);
  const detected = bodyCandidates(body, content.message.subject);
  if (/(^|\n)\s*>|On .{1,120}wrote:|-----Original Message-----/i.test(body)) warnings.push("Quoted message content may contain older dates. Verify the current message.");
  if (!candidates.length) candidates.push(...detected);
  else if (detected.length && !detected.every(b => candidates.some(c => {
    try { const a = resolveEvent(c), d = resolveEvent(b); return a.start === d.start && a.end === d.end; } catch { return false; }
  }))) {
    warnings.push("The visible message and calendar invite may disagree. Compare the original sources before exporting.");
  }
  const unique: Candidate[] = [];
  const seen = new Map<string, Candidate>();
  for (const c of candidates.slice(0,48)) {
    // Equivalent scheduling/content only; revisions and conflicting copies remain distinct.
    const key = (v: Candidate) => {
      let dates: unknown = [v.start,v.end,v.zone];
      try { dates = resolveEvent(v); } catch { /* Unresolved dates remain distinct. */ }
      return JSON.stringify([v.title,dates,v.allDay,v.location,v.url,v.description,v.identity,v.recurring,v.cancelled,v.warnings]);
    };
    const fingerprint = key(c);
    const same = seen.get(fingerprint);
    if (same) { same.sources = [...new Set([...same.sources,...c.sources])]; same.originals.push(...c.originals.filter(o => !same.originals.some(x => x.text === o.text))); }
    else if (unique.length < 12) { unique.push(c); seen.set(fingerprint, c); }
    else if (!warnings.includes("Only the first 12 distinct events are shown. Review the original calendar for additional events.")) warnings.push("Only the first 12 distinct events are shown. Review the original calendar for additional events.");
  }
  if (!unique.length) warnings.push("No complete event was detected. Enter the details manually; relative dates, numeric dates and quoted alternatives need your review.");
  if (unique.length > 1) warnings.push("Several events or invite revisions were found. Choose one and verify which is current.");
  return { candidates: unique, warnings };
}
export function resolveEvent(c: Candidate): { start: string; end: string } {
  if (!c.title.trim() || c.title.length > 300 || c.location.length > 500 || c.description.length > 2000) throw Error("Enter a title and keep the fields within their limits.");
  if (c.url && !safeUrl(c.url)) throw Error("Meeting link must be a valid HTTPS URL without credentials.");
  if (c.allDay) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.start) || !/^\d{4}-\d{2}-\d{2}$/.test(c.end)) throw Error("Enter valid dates.");
    const start = Temporal.PlainDate.from(c.start), end = Temporal.PlainDate.from(c.end);
    if (Temporal.PlainDate.compare(start,end) >= 0) throw Error("End date must be after the start (exclusive).");
    return { start: start.toString().replaceAll("-",""), end: end.toString().replaceAll("-","") };
  }
  if (!c.zone || !/^(UTC|[A-Za-z_]+\/[A-Za-z0-9_+\-]+(?:\/[A-Za-z0-9_+\-]+)?)$/.test(c.zone)) throw Error("Choose a named IANA time zone, such as Europe/Tallinn.");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(c.start) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(c.end)) throw Error("Enter complete start and end dates and times.");
  try {
    const start = Temporal.PlainDateTime.from(c.start).toZonedDateTime(c.zone,{ disambiguation: "reject" });
    const end = Temporal.PlainDateTime.from(c.end).toZonedDateTime(c.zone,{ disambiguation: "reject" });
    if (Temporal.ZonedDateTime.compare(start,end) >= 0) throw Error("End must be after start.");
    const format = (t: Temporal.ZonedDateTime) => t.toInstant().toString({ smallestUnit: "second" }).replaceAll(/[-:]/g,"");
    return { start: format(start), end: format(end) };
  } catch { throw Error("Check the dates, end after start, and IANA zone. A DST gap or repeated hour needs an explicit UTC correction."); }
}
export function highConfidence(c: Candidate): boolean {
  if (c.warnings.length || c.cancelled || c.recurring) return false;
  try { resolveEvent(c); return true; } catch { return false; }
}
export function googleCalendarUrl(c: Candidate): string {
  const dates = resolveEvent(c);
  const url = new URL("https://calendar.google.com/calendar/render");
  url.search = new URLSearchParams({ action: "TEMPLATE", text: c.title, dates: `${dates.start}/${dates.end}`, details: [c.description,c.url].filter(Boolean).join("\n"), location: c.location }).toString();
  return url.href;
}
// Fold by UTF-8 octets, without splitting a code point (RFC 5545 section 3.1).
function fold(line: string): string {
  let out = "", length = 0;
  for (const char of line) { const bytes = new TextEncoder().encode(char).length; if (length + bytes > 75) { out += "\r\n "; length = 1; } out += char; length += bytes; }
  return out;
}
const escapeText = (s: string) => s.replace(/\r\n?/g,"\n").replaceAll("\\","\\\\").replaceAll("\n","\\n").replaceAll(";","\\;").replaceAll(",","\\,").replace(/[\x00-\x08\x0b-\x1f\x7f]/g,"");
export function personalIcs(c: Candidate, messageKey: string, now = new Date()): string {
  const dates = resolveEvent(c);
  let a = 2166136261, b = 5381;
  for (const char of `${messageKey}|${c.identity}`) { a = Math.imul(a ^ char.charCodeAt(0),16777619); b = Math.imul(b,33) ^ char.charCodeAt(0); }
  const uid = `${(a>>>0).toString(16)}${(b>>>0).toString(16)}@personal.dakia.invalid`;
  return ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Dakia//Personal copy//EN","CALSCALE:GREGORIAN","BEGIN:VEVENT",`UID:${uid}`,`DTSTAMP:${now.toISOString().replace(/[-:]/g,"").replace(/\.\d{3}/,"")}`,
    `${c.allDay ? "DTSTART;VALUE=DATE" : "DTSTART"}:${dates.start}`,`${c.allDay ? "DTEND;VALUE=DATE" : "DTEND"}:${dates.end}`,
    `SUMMARY:${escapeText(c.title)}`,`LOCATION:${escapeText(c.location)}`,`DESCRIPTION:${escapeText([c.description,c.url].filter(Boolean).join("\n"))}`,"END:VEVENT","END:VCALENDAR", ""].map(fold).join("\r\n");
}
export function downloadCalendar(text: string, original = false) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = original ? "original-invite.ics" : "personal-event.ics"; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
