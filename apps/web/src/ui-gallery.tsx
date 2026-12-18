// Separate Vite development entry. This is not included in the production build.
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Disclosure, Toast, Button, ConfirmationButton, DateTimeSelector, DakiaProvider, IconButton, DropdownMenu, DropdownMenuItem, DropdownSubmenu, DropdownMenuDivider, MailActionButton, SearchField, FilterChip, FilterList, FilterPopover, useDakiaColorScheme } from "@dakia/ui";
import { Archive, ChevronRight, Mail, Plus, Search, SlidersHorizontal, SunMoon, X } from "@dakia/ui/icons";
import "@fontsource-variable/ibm-plex-sans/wght.css";
import "@fontsource-variable/ibm-plex-sans/wght-italic.css";
import "./styles.css";
import "@dakia/ui/styles.css";

function Gallery() {
  const { colorScheme, setColorScheme } = useDakiaColorScheme();
  const [status, setStatus] = useState<"idle" | "pending" | "success" | "error">("idle");
  const [picker, setPicker] = useState<"Snooze until" | "Send later" | null>(null);
  const [chosenTime, setChosenTime] = useState("");
  const [menuResult, setMenuResult] = useState("");
  const [messageReady, setMessageReady] = useState(false);
  const [messageFailed, setMessageFailed] = useState(false);
  const [category, setCategory] = useState("People");
  const [query, setQuery] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [unread, setUnread] = useState(false);
  const [loading, setLoading] = useState(false);
  const [fail, setFail] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <main style={{ maxWidth: 720, padding: 24, margin: "0 auto" }}>
    <h1>Dakia UI components</h1>
    <IconButton label={colorScheme === "dark" ? "Light theme" : "Dark theme"} onClick={() => setColorScheme(colorScheme === "dark" ? "light" : "dark")}><SunMoon size={18} /></IconButton>
    <h2 style={{ marginTop: 24 }}>Search and filters</h2>
    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
      <SearchField label="Search example mail" value={query} onChange={setQuery} onSearch={() => setMenuResult(`Searching for ${query}`)} icon={<Search size={17} />} clearIcon={<X size={15} />}
        options={query ? [{ id: "launch", label: "A few thoughts on the launch", description: "Maya Chen · Work", group: "Messages", icon: <Archive size={16} />, onSelect: () => setMenuResult("Opened launch message") }] : []} />
      <FilterPopover opened={filtersOpen} onChange={setFiltersOpen} label="Example filters" trigger={<Button variant="secondary" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)} leftSection={<SlidersHorizontal size={16} />}>Filters</Button>}>
        <FilterList label="Example filter" searchLabel="Find an example filter" searchIcon={<Search size={15} />} trailingIcon={<ChevronRight size={14} />} closeControl={<IconButton label="Close example filters" onClick={() => setFiltersOpen(false)}><X size={15} /></IconButton>} items={[{ value: "unread", label: "Unread", icon: <Mail size={15} /> }]} onSelect={() => { setUnread(true); setFiltersOpen(false); }} />
      </FilterPopover>
    </div>
    {unread && <div style={{ marginTop: 12 }}><FilterChip label="Unread" removeIcon={<X size={12} />} onEdit={() => setFiltersOpen(true)} onRemove={() => setUnread(false)} /></div>}
    <h2 style={{ marginTop: 24 }}>Buttons</h2>
    <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
      <Button>Primary</Button><Button variant="secondary">Secondary</Button><Button variant="tertiary">Tertiary</Button><Button tone="danger">Delete</Button><Button disabled>Unavailable</Button><Button loading>Loading</Button>
    </div>
    <h2 style={{ marginTop: 24 }}>Interaction states</h2>
    {(["primary", "secondary", "tertiary"] as const).map(variant => <div key={variant} style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBlock: 12 }}>
      <Button variant={variant}>{variant} ready</Button>
      <Button variant={variant} disabled>{variant} disabled</Button>
      <Button variant={variant} loading>{variant} loading</Button>
      <IconButton variant={variant} label={`${variant} icon action`}><Plus size={16} /></IconButton>
      <IconButton variant={variant} label={`${variant} icon disabled`} disabled><Plus size={16} /></IconButton>
      <IconButton variant={variant} label={`${variant} icon loading`} loading><Plus size={16} /></IconButton>
    </div>)}
    <Button keepFocusable loading={loading} onClick={() => { setLoading(true); timer.current = setTimeout(() => setLoading(false), 1200); }}>Save changes</Button>
    <div style={{ marginBlock: 16 }}><MailActionButton label="Archive" icon={<Archive size={18} />} shortcutHint={<kbd className="key-hint" aria-hidden="true">E</kbd>} /></div>
    <h2 style={{ marginTop: 24 }}>Dropdown menus</h2>
    <DropdownMenu label="Example actions" trigger={<Button variant="secondary">Actions</Button>}>
      <DropdownMenuItem label="Archive" icon={<Archive size={16} />} shortcutHint={<kbd>E</kbd>} onClick={() => setMenuResult("Archived")} />
      <DropdownMenuItem label="Unavailable action" disabled />
      <DropdownSubmenu label="Category">
        {["People", "Notifications", "Promotions"].map(label => <DropdownMenuItem key={label} label={label} checked={category === label} onClick={() => { setCategory(label); setMenuResult(label); }} />)}
      </DropdownSubmenu>
      <DropdownMenuDivider />
      <DropdownMenuItem label="Settings" onClick={() => setMenuResult("Settings selected")} />
    </DropdownMenu>
    {menuResult && <p role="status">{menuResult}</p>}
    <h2 style={{ marginTop: 24 }}>Mail feedback</h2>
    <Disclosure label="Message recovery">
      {messageReady ? <p>The team review starts at ten on Thursday.</p> :
        <Button onClick={() => setMessageFailed(true)}>Load message</Button>}
    </Disclosure>
    <div className="dakia-toast-stack">
      <Toast tone="error" actions={<Button variant="tertiary" onClick={() => {
        setMessageFailed(false);
        setMessageReady(true);
      }}>Retry message</Button>}>{messageFailed ? "Couldn’t load this message" : undefined}</Toast>
    </div>
    <h2 style={{ marginTop: 24 }}>Confirmation</h2>
    <label style={{ display: "block", marginBottom: 12 }}><input type="checkbox" checked={fail} onChange={event => setFail(event.target.checked)} />Simulate a failed save</label>
    <ConfirmationButton status={status} onClick={() => { setStatus("pending"); timer.current = setTimeout(() => setStatus(fail ? "error" : "success"), 700); }}>Save translation settings</ConfirmationButton>
    {status === "error" && <p role="alert">Couldn’t save. Try again.</p>}
    <h2 style={{ marginTop: 24 }}>Date and time</h2>
    <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
      <Button onClick={() => setPicker("Snooze until")}>Snooze</Button>
      <Button variant="secondary" onClick={() => setPicker("Send later")}>Send later</Button>
    </div>
    {chosenTime && <p role="status">Selected: {chosenTime}</p>}
    {picker && <DateTimeSelector opened title={picker} confirmLabel={picker === "Snooze until" ? "Snooze" : "Set send time"}
      value={chosenTime} onChoose={setChosenTime} onClose={() => setPicker(null)} />}
  </main>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><DakiaProvider><Gallery /></DakiaProvider></StrictMode>);
