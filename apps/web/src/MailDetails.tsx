import { CopyButton, Tooltip } from "@dakia/ui";
import type { Message } from "@dakia/api-types";
import { ExternalLink } from "@dakia/ui/icons";
import { classification, safeDetailLink } from "./classification";
import { Unsubscribe } from "./Unsubscribe";

const referenceLabels: Partial<Record<string, string>> = {
  order: "Copy order number",
  flight_booking: "Copy booking reference",
};

export function MailDetails({ message, reader = false }: { message: Message; reader?: boolean }) {
  const c = classification(message);
  const details = c.details.filter(d => c.types.includes(d.email_type) && d.value.trim()
    && (d.email_type !== "shipping" || (d.action === "open" && d.label === "Track shipment"))
    && (d.action !== "open" || safeDetailLink(d.value)));
  // Use only supplied classification and facts. Never infer a new mail type here.
  const newsletter = !reader && c.types.includes("newsletter");
  if (!details.length && !newsletter) return null;
  return <div className={`${reader ? "reader-mail-details" : "mail-details"}${newsletter || details.some(d => d.action) ? " has-actions" : ""}`} aria-label="Detected email information">
    {details.map((detail, i) => {
      const detailLabel = detail.label.toLowerCase();
      const label = (detailLabel === "reference" && referenceLabels[detail.email_type])
        || (detail.email_type === "order" && ["order reference", "order number"].includes(detailLabel)
          ? "Copy order number" : `Copy ${detailLabel}`);
      const url = detail.action === "open" ? safeDetailLink(detail.value) : null;
      return <div className="mail-detail" key={i}>
        {reader && detail.action === "copy" && <><span className="detail-label">{label.slice(5)}</span><span className="detail-value" dir="auto">{detail.value}</span></>}
        {detail.action === "copy" ? <CopyButton aria-label={label} variant={reader ? "tertiary" : "secondary"} className="context-copy" value={detail.value} title={label}>{reader ? "" : label}</CopyButton>
          : url ? <Tooltip label={`${detail.label} · ${url.hostname}`}><a href={url.href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"><ExternalLink size={14} aria-hidden="true" />{detail.label}<span className="detail-domain">{url.hostname}</span></a></Tooltip>
          : <span>{detail.label}: {detail.value}</span>}
      </div>;
    })}
    {newsletter && <Unsubscribe message={message} lazy />}
  </div>;
}
