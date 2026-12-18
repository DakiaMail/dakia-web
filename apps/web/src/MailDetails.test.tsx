import { DakiaProvider } from "@dakia/ui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Message } from "@dakia/api-types";
import { MailDetails } from "./MailDetails";
import { classification } from "./classification";
import { page as mail } from "../browser/fixtures";
beforeEach(()=>vi.stubGlobal("matchMedia", vi.fn(()=>({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}))));
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const message=():Message=>({...mail.rows[0],classification:{...classification(mail.rows[0]),status:"ready",types:["verification_code"],attention:[{label:"Verification code",expires_at:new Date(Date.now()+60000).toISOString()}],details:[{email_type:"verification_code",label:"Code",value:"123456",action:"copy"}]}});
it("uses a compact descriptive copy label without revealing the reference", async()=>{
 const m=message();m.classification!.types=["order"];m.classification!.details=[{email_type:"order",label:"Order reference",value:"fixture-order-with-a-very-long-reference",action:"copy"}];
 const writeText=vi.fn().mockResolvedValue(undefined);vi.stubGlobal("navigator", { platform: navigator.platform, userAgent: navigator.userAgent, clipboard: { writeText } });
 render(<MailDetails message={m}/>,{wrapper:DakiaProvider});
 fireEvent.click(screen.getByRole("button",{name:"Copy order number"}));
 expect(writeText).toHaveBeenCalledWith("fixture-order-with-a-very-long-reference");
 expect(screen.queryByText(/fixture-order-with/)).toBeNull();
 await screen.findByText("Copied", { selector: "[role=status]" });
});
it("gives flight references a descriptive action", ()=>{
 const m=message();m.classification!.types=["flight_booking"];m.classification!.details=[{email_type:"flight_booking",label:"Reference",value:"SYNTHETIC-REF",action:"copy"}];
 render(<MailDetails message={m}/>,{wrapper:DakiaProvider});expect(screen.getByRole("button",{name:"Copy booking reference"})).toBeTruthy();
});
it("copies the exact detected code without opening the message",async()=>{
 const writeText=vi.fn().mockResolvedValue(undefined);vi.stubGlobal("navigator", { platform: navigator.platform, userAgent: navigator.userAgent, clipboard: { writeText } });
 render(<MailDetails message={message()}/>,{wrapper:DakiaProvider});fireEvent.click(screen.getByRole("button",{name:"Copy code"}));
 expect(writeText).toHaveBeenCalledWith("123456");await screen.findByText("Copied", { selector: "[role=status]" });
});
it("keeps expired codes copyable and never invents facts for a manually added type",()=>{
 const m=message();m.classification!.attention[0].expires_at="2000-01-01T00:00:00.000Z";m.classification!.types.push("flight_booking");render(<MailDetails message={m}/>,{wrapper:DakiaProvider});
 expect(screen.getByRole("button", {name:"Copy code"})).toBeTruthy();expect(screen.queryByText("Codes · Flights")).toBeNull();
});
it.each([false, true])("keeps shipping links and drops cached status and reference details (reader: %s)", reader => {
 const m=message();m.classification!.types=["shipping"];m.classification!.details=[
  {email_type:"shipping",label:"Track shipment",value:"https://carrier.example/track/123",action:"open"},
  {email_type:"shipping",label:"Track shipment",value:"javascript:alert(1)",action:"open"},
  {email_type:"shipping",label:"Status",value:"out for delivery",action:null},
  {email_type:"shipping",label:"Reference",value:"SYNTHETIC-REF",action:"copy"},
 ];
 render(<MailDetails message={m} reader={reader}/>,{wrapper:DakiaProvider});
 const link=screen.getByRole("link",{name:"Track shipment carrier.example"});
 expect(link.getAttribute("rel")).toBe("noopener noreferrer");
 expect(link.getAttribute("referrerpolicy")).toBe("no-referrer");
 expect(screen.getAllByRole("link")).toHaveLength(1);
 expect(screen.queryByText(/out for delivery|SYNTHETIC-REF/i)).toBeNull();
 expect(screen.queryByRole("button",{name:/copy/i})).toBeNull();
});

it("does not turn a manually detected type into a fact or visible category label",()=>{
 const m=message();m.classification!.types=["invoice"];m.classification!.details=[];
 const {container}=render(<MailDetails message={m}/>,{wrapper:DakiaProvider});expect(container.querySelector(".mail-details")).toBeNull();
});
