// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import ICAL from "ical.js";
import { content } from "../../browser/fixtures";
import { detectEvents, emptyCandidate, googleCalendarUrl, highConfidence, personalIcs, resolveEvent, safeUrl, visibleBody } from "./events";
const recruiting = `Interview reminder\n\nLocation\nhttps://meet.example.invalid/room-fixture\n\nDecember 4, 2026\n• 12:00–12:30 (Europe/Tallinn)`;
const ics = (extra = "", method = "REQUEST") => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:${method}\r\nBEGIN:VEVENT\r\nUID:synthetic-invite@example.invalid\r\nSEQUENCE:1\r\nDTSTAMP:20261201T090000Z\r\nDTSTART:20261204T100000Z\r\nDTEND:20261204T103000Z\r\nSUMMARY:Fixture interview\r\nORGANIZER:mailto:organizer@example.invalid\r\nATTENDEE:mailto:guest@example.invalid\r\n${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`;
const input = (text = recruiting) => ({ ...content, text, html: "", attachments: [], message: { ...content.message, subject: "Fixture interview" } });
describe("calendar detection and safe personal exports", () => {
  it("detects a date heading, separate range, parenthesized IANA zone and earlier location", () => {
    const { candidates: [c], warnings } = detectEvents(input());
    expect(warnings).toEqual([]); expect(highConfidence(c)).toBe(true);
    expect(c.start).toBe("2026-12-04T12:00"); expect(c.end).toBe("2026-12-04T12:30"); expect(c.zone).toBe("Europe/Tallinn");
    expect(c.url).toBe("https://meet.example.invalid/room-fixture");
    expect(detectEvents(input(recruiting.replace("Europe/Tallinn","Etc/GMT+2"))).candidates[0].zone).toBe("Etc/GMT+2"); expect(resolveEvent(c)).toEqual({start:"20261204T100000Z",end:"20261204T103000Z"});
  });
  it("deduplicates equivalent unnamed inline and named attached ICS and compares body by instant", () => {
    const result = detectEvents({ ...input(), calendar_sources: [{source:"Inline calendar",text:ics()},{source:"Attached calendar",text:ics()}] });
    expect(result.candidates).toHaveLength(1); expect(result.candidates[0].sources).toEqual(["Inline calendar","Attached calendar"]);
    expect(result.warnings).toEqual([]); expect(result.candidates[0].evidence).toContain("Sequence");
    expect(result.candidates[0].warnings.join(" ")).toContain("sequence 1");
  });
  it("keeps cancellation and newer revision separate, suppresses normal suggestion and never flattens recurrence silently", () => {
    const result = detectEvents({...input(""),calendar_sources:[{source:"Earlier cancellation",text:ics("", "CANCEL")},{source:"Current invite",text:ics("RRULE:FREQ=WEEKLY;COUNT=3\r\n")} ]});
    expect(result.candidates).toHaveLength(2); expect(result.warnings.join(" ")).toContain("Several");
    expect(result.candidates[0].cancelled).toBe(true); expect(result.candidates[1].recurring).toBe(true);
    expect(result.candidates.every(c=>!highConfidence(c))).toBe(true);
  });
  it("reveals conflicting sources and multiple body events without merging unrelated fields", () => {
    expect(detectEvents({...input(recruiting.replace("12:00","13:00")),calendar_sources:[{source:"Invite",text:ics()}]}).warnings.join(" ")).toContain("disagree");
    const result = detectEvents(input("December 4, 2026 12:00–12:30 Europe/Tallinn\nDecember 5, 2026 09:00–10:00 UTC"));
    expect(result.candidates).toHaveLength(2); expect(result.warnings.join(" ")).toContain("Several");
  });
  it("rejects DST gaps and overlaps, invalid dates/zones and ambiguous numeric or relative dates", () => {
    const c = {...emptyCandidate("Synthetic"),start:"2026-03-29T03:15",end:"2026-03-29T04:15",zone:"Europe/Tallinn"};
    expect(()=>resolveEvent(c)).toThrow(/DST/);
    expect(()=>resolveEvent({...c,start:"2026-10-25T03:15",end:"2026-10-25T04:15"})).toThrow(/DST/);
    expect(()=>resolveEvent({...c,start:"2026-02-30T12:00"})).toThrow();
    expect(()=>resolveEvent({...c,zone:"CST"})).toThrow(/IANA/);
    for (const text of ["Tomorrow 12:00–12:30", "04/05/2026 12:00–12:30 UTC", "December 4 12:00–12:30 UTC"]) expect(detectEvents(input(text)).candidates).toEqual([]);
    expect(highConfidence(detectEvents(input(recruiting.replace("Europe/Tallinn","CST"))).candidates[0])).toBe(false);
  });
  it("uses exclusive all-day dates and UTC across midnight", () => {
    const c={...emptyCandidate("All day"),allDay:true,start:"2026-12-04",end:"2026-12-05"};
    expect(personalIcs(c,"fixture")).toContain("DTEND;VALUE=DATE:20261205");
    expect(()=>resolveEvent({...c,end:c.start})).toThrow();
    expect(resolveEvent({...c,allDay:false,zone:"Europe/Tallinn",start:"2026-12-04T23:45",end:"2026-12-05T00:15"})).toEqual({start:"20261204T214500Z",end:"20261204T221500Z"});
  });
  it("exports no guests, scheduling, alarms or remote resources; escapes injection, folds UTF-8 and keeps UID stable", () => {
    const c=detectEvents({...input(""),calendar_sources:[{source:"Invite",text:ics("ATTACH:https://example.invalid/remote\r\nBEGIN:VALARM\r\nTRIGGER:-PT5M\r\nACTION:DISPLAY\r\nDESCRIPTION:Alarm\r\nEND:VALARM\r\n")}]}).candidates[0];
    c.title="Title\r\nATTENDEE:mailto:injected@example.invalid;comma,"; c.description="😀".repeat(250);
    const exported=personalIcs(c,"synthetic-account/message");
    const event = new ICAL.Component(ICAL.parse(exported)).getFirstSubcomponent("vevent")!;
    expect(event.getFirstPropertyValue("summary")).toBe(c.title.replace("\r\n","\n"));
    for (const p of ["attendee","organizer","attach","rrule"]) expect(event.hasProperty(p)).toBe(false);
    expect(event.getAllSubcomponents("valarm")).toEqual([]);
    expect(exported).not.toMatch(/^METHOD:/m);
    expect(exported.split("\r\n").every(l=>new TextEncoder().encode(l).length<=75)).toBe(true);
    expect(event.getFirstPropertyValue("uid")).toBe(new ICAL.Component(ICAL.parse(personalIcs(c,"synthetic-account/message"))).getFirstSubcomponent("vevent")!.getFirstPropertyValue("uid"));
    const url=new URL(googleCalendarUrl(c)); expect(url.origin).toBe("https://calendar.google.com"); expect([...url.searchParams.keys()]).not.toContain("add");
  });
  it("bounds malicious input, blocks unsafe links, leaves tracking and hidden HTML inert", () => {
    expect(detectEvents({...input(""),calendar_sources:[{source:"Invalid date",text:ics().replace("20261204T100000Z","20260230T100000Z")}]}).candidates).toHaveLength(0);
    for (const text of ["x".repeat(70000), "BEGIN:VCALENDAR\n".repeat(20), "not a calendar", ""]) expect(detectEvents({...input(""),calendar_sources:[{source:"Fixture",text}]}).warnings.join(" ")).toContain("safely");
    for (const url of ["javascript:alert(1)","data:text/html,test","https://user:pass@example.invalid","https://example.invalid/\r\nX:test"]) expect(safeUrl(url)).toBe("");
    const html=`<img src="https://tracker.example.invalid/pixel"><div hidden>December 5, 2026 09:00–10:00 UTC</div><p>Location <a href="https://meet.example.invalid/synthetic">Join call</a></p><p>December 4, 2026</p><p>12:00–12:30 (Europe/Tallinn)</p>`;
    const c={...input(""),html}; expect(visibleBody(c)).not.toContain("tracker"); expect(detectEvents(c).candidates[0].url).toBe("https://meet.example.invalid/synthetic");
  });
});
