// Fictional itinerary shared by the HTML message and its plain-text alternative.
export function flightNotice(reference: string, departure: Date) {
  const date = departure.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  const title = "Your flight to Copenhagen has been cancelled";
  const explanation = "Hi Alex, severe winds in Copenhagen mean we can’t operate your flight. We’re sorry for the change to your plans.";
  const next = "You can choose a replacement flight or request a refund. Reply to our reservations team with your booking reference and we’ll help you with either option.";
  return {
    text: `North Air\n\n${title}\n\n${explanation}\n\nNA 217 · ${date}\nTallinn (TLL) 08:40 to Copenhagen (CPH) 09:20, local times.\nBooking reference: ${reference}\n\n${next}`,
    html: `<div style="max-width:560px;margin:0 auto;font:15px/1.5 Arial,sans-serif;background:#f7f8f6;color:#203638">
      <div style="background:#173d43;color:white;padding:16px 20px;font-size:21px;font-weight:bold">North Air</div>
      <div style="padding:18px 20px">
        <p style="margin:0;color:#86422c;font-weight:bold">Flight cancellation</p>
        <h2 style="margin:4px 0 12px;font-size:24px;line-height:1.15">${title}</h2>
        <p>${explanation}</p>
        <div style="background:white;border:1px solid #cdd8d5;padding:14px 16px">
          <p style="margin:0">NA 217 &nbsp;·&nbsp; ${date}</p>
          <p style="font-size:21px;font-weight:bold;margin:8px 0">Tallinn → Copenhagen</p>
          <p style="margin:0">TLL 08:40 &nbsp;·&nbsp; CPH 09:20 (local times)</p>
          <p style="border-top:1px solid #d5dfda;padding-top:10px;margin-bottom:0">Booking reference &nbsp;<b>${reference}</b></p>
        </div>
        <p>${next}</p><p>North Air Reservations</p>
      </div>
    </div>`,
  };
}
