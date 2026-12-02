import { useMemo, useState } from "react";
import type { MessageContent } from "@dakia/api-types";
import { Modal } from "../ui";
import { detectEvents, downloadCalendar, emptyCandidate, googleCalendarUrl, highConfidence, personalIcs, resolveEvent, type Candidate } from "./events";
import "./calendar.css";

export function CalendarSuggestion({ content, onReview }: { content: MessageContent; onReview: () => void }) {
  const found = useMemo(() => detectEvents(content), [content]);
  if (found.warnings.length || found.candidates.length !== 1 || !highConfidence(found.candidates[0])) return null;
  return <div className="calendar-suggestion"><span>Event found</span><button onClick={onReview}>Review<span className="sr-only"> calendar event</span></button></div>;
}
export function CalendarReview({ content, onClose, restoreFocus }: { content: MessageContent; onClose: () => void; restoreFocus: () => HTMLElement | null }) {
  const found = useMemo(() => detectEvents(content), [content]);
  const choices = found.candidates.length ? found.candidates : [emptyCandidate(content.message.subject)];
  const [index, setIndex] = useState(0);
  const [draft, setDraft] = useState<Candidate>(() => choices[0]);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState("");
  const warnings = [...found.warnings, ...draft.warnings];
  const needsConfirmation = warnings.length > 0 || draft.invite || choices.length > 1;
  let error = "";
  try { resolveEvent(draft); } catch (e) { error = (e as Error).message; }
  const originals = draft.originals.length ? draft.originals : (content.calendar_sources || []).filter((o,i,all) => o.text && new TextEncoder().encode(o.text).length <= 65536 && all.findIndex(x => x.text === o.text) === i).slice(0,4);
  const ready = !error && (!needsConfirmation || confirmed);
  const update = <K extends keyof Candidate>(key: K, value: Candidate[K]) => { setDraft(d => ({ ...d, [key]: value })); setStatus(""); };
  return <Modal title="Review calendar event" onClose={onClose} className="calendar-review" initialFocus="#calendar-title" restoreFocus={restoreFocus}>
    <div className="calendar-review-body">
    <p>No guests; creates a personal copy. It will not follow organizer reschedules or cancellations.</p>
    <p className="calendar-muted">Dakia cannot check your calendar or confirm a save. Repeated exports may create duplicates.</p>
    {choices.length > 1 && <label>Event or invite revision<select aria-label="Event or invite revision" value={index} onChange={e => {
      const i = Number(e.target.value); setIndex(i); setDraft(choices[i]); setConfirmed(false); setStatus("");
    }}>{choices.map((c,i) => <option key={i} value={i}>{i+1}. {c.title || "Untitled"} — {c.start || "Date missing"}{c.cancelled ? " · Cancelled" : c.recurring ? " · Recurring" : ""}{c.warnings.some(w => w.startsWith("Updated invite")) ? ` · ${c.warnings.find(w => w.startsWith("Updated invite"))?.split(".")[0]}` : ""}</option>)}</select></label>}
    {!!warnings.length && <div className="calendar-warnings" role="note"><strong>Review needed</strong><ul>{warnings.map((w,i) => <li key={i}>{w}</li>)}</ul></div>}
    <div className="calendar-fields">
      <label>Title<input id="calendar-title" value={draft.title} maxLength={300} onChange={e => update("title",e.target.value)} /></label>
      <label className="calendar-check"><input type="checkbox" checked={draft.allDay} onChange={e => {
        const allDay = e.target.checked; setDraft(d => ({ ...d, allDay, start: allDay ? d.start.slice(0,10) : d.start ? `${d.start.slice(0,10)}T09:00` : "", end: allDay ? d.end.slice(0,10) : d.end ? `${d.end.slice(0,10)}T10:00` : "" }));
      }} />All day</label>
      <div className="calendar-dates"><label>Start<input aria-label="Start" type={draft.allDay ? "date" : "datetime-local"} step={draft.allDay ? undefined : 1} value={draft.start} onChange={e => update("start",e.target.value)} /></label>
      <label>{draft.allDay ? "End date (exclusive)" : "End"}<input aria-label={draft.allDay ? "End date (exclusive)" : "End"} type={draft.allDay ? "date" : "datetime-local"} step={draft.allDay ? undefined : 1} value={draft.end} onChange={e => update("end",e.target.value)} /></label></div>
      {!draft.allDay && <label>Time zone (IANA)<input placeholder="Europe/Tallinn" value={draft.zone} maxLength={100} onChange={e => update("zone",e.target.value)} /><small>Copied from the source when explicit. No browser zone is assumed. For a repeated DST hour, enter confirmed UTC times and choose UTC.</small></label>}
      <label>Location<input value={draft.location} maxLength={500} onChange={e => update("location",e.target.value)} /></label>
      <label>Meeting link<input type="url" value={draft.url} maxLength={2000} onChange={e => update("url",e.target.value)} /></label>
      <label>Description<textarea value={draft.description} maxLength={2000} rows={3} onChange={e => update("description",e.target.value)} /></label>
    </div>
    <details><summary>Source and original invite</summary><p>{draft.sources.join(" · ")}</p><pre className="calendar-evidence">{draft.evidence || "No scheduling details were detected. Use the original message to fill this draft."}</pre>
      {draft.invite && <p>Dakia cannot verify whether this is the latest organizer invitation. Compare updates before copying. The original may contain guests, recurrence and scheduling instructions.</p>}
      {originals.map((o,i) => <button key={i} onClick={() => { downloadCalendar(o.text,true); setStatus("Downloaded original invite; no RSVP was sent."); }}>Download original invite{originals.length > 1 ? ` ${i+1}` : ""}</button>)}
    </details>
    {needsConfirmation && <label className="calendar-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{draft.recurring || draft.cancelled ? "I reviewed the warnings and explicitly choose one personal occurrence, even if the original is recurring or cancelled." : "I reviewed the sources, dates, time zone and invite status."}</label>}
    {error && <p className="calendar-validation" role="status">{error}</p>}
    <p className="calendar-muted">Opening Google Calendar sends these reviewed fields to Google. Download ICS keeps the export on this device.</p>
    <div className="calendar-actions"><button disabled={!ready} onClick={() => { downloadCalendar(personalIcs(draft, `${content.message.account_id}/${content.message.id}`)); setStatus("Downloaded ICS. Import it in your calendar; it has not been saved by Dakia."); }}>Download ICS</button>
      {ready ? <a className="calendar-google" href={googleCalendarUrl(draft)} target="_blank" rel="noopener noreferrer" onClick={() => setStatus("Opened Google Calendar. Review and save there; Dakia cannot confirm a save.")}>Open in Google Calendar</a> : <button disabled>Open in Google Calendar</button>}
    </div><p role="status">{status}</p>
    </div>
  </Modal>;
}
