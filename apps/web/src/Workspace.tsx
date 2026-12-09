import "./settings.css";
import { Button, IconButton } from "@dakia/ui";
import { Menu, Plus, Settings, Trash2 } from "@dakia/ui/icons";
import type { Account } from "@dakia/api-types";
import { useEffect, useRef, useState } from "react";
import { SearchSettings } from "./SearchSettings";
import { AgentConnections } from "./AgentConnections";
import { TranslationSettings } from "./TranslationSettings";
import { Invitations } from "./Invitations";
import { BlockedSenders } from "./BlockedSenders";
import { ReleaseSettings } from "./Releases";
import { NotificationSettings } from "./NotificationSettings";
import { MailLinkSettings } from "./MailLinkSettings";
import { InstallApp } from "./InstallApp";

export function Workspace({ updatesFocus = 0, userId, accounts, onOpenNavigation, onConnect, onSettings, onRemove, onReconnect, alwaysLoadImages, onImagePrivacyChange, blockHiddenImages, onHiddenImagesChange, keyboardHints, onKeyboardHintsChange, keyboardShortcuts, onKeyboardShortcutsChange, onShortcutHelp }: {
  updatesFocus?: number;
  userId?: string;
  keyboardHints: boolean;
  onKeyboardHintsChange: (enabled: boolean) => void;
  keyboardShortcuts: boolean;
  onKeyboardShortcutsChange: (enabled: boolean) => void;
  onShortcutHelp: () => void;
  accounts: Account[];
  onOpenNavigation: () => void;
  onConnect: () => void;
  onSettings: (account: Account) => void;
  onRemove: (account: Account) => void;
  onReconnect: (account: Account) => void;
  alwaysLoadImages: boolean;
  onImagePrivacyChange: (enabled: boolean) => void;
  blockHiddenImages: boolean;
  onHiddenImagesChange: (enabled: boolean) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [privacyError, setPrivacyError] = useState("");
  const [keyboardError, setKeyboardError] = useState("");
  useEffect(() => { if (!updatesFocus) heading.current?.focus(); }, [updatesFocus]);
  return <main className="workspace-page" aria-label="Settings">
    <div className="workspace-content">
      <section aria-labelledby="workspace-accounts">
        <div className="workspace-section-heading"><div className="settings-title"><IconButton className="settings-navigation" label="Open navigation" onClick={onOpenNavigation}><Menu size={16} /></IconButton><h2 id="workspace-accounts" ref={heading} tabIndex={-1}>Email accounts</h2></div><Button variant="primary" title="Connect account" onClick={onConnect}><Plus size={16} />Connect account</Button></div>
        <div className="workspace-accounts">
          {accounts.map((account) => <article className="workspace-account" key={account.id} aria-label={account.display_name || account.email}>
            <div className="settings-account-details"><h3>{account.display_name || account.email}</h3><p>{account.display_name && account.display_name.toLowerCase() !== account.email.toLowerCase() && `${account.email} · `}{account.state === "ready" ? "Connected" : "Needs attention"}</p></div>
            <div className="workspace-account-actions"><IconButton variant="secondary" label="Mailbox settings" onClick={() => onSettings(account)}><Settings size={14} /></IconButton>{account.state !== "ready" && <Button variant="secondary" title="Reconnect" onClick={() => onReconnect(account)}>Reconnect</Button>}<IconButton label="Remove account" onClick={() => onRemove(account)}><Trash2 size={14} /></IconButton></div>
          </article>)}
          {!accounts.length && <p className="workspace-intro">Connect an email account to get started.</p>}
        </div>
      </section>
      <section className="workspace-notifications" aria-labelledby="workspace-privacy">
        <div><h2 id="workspace-privacy">Email privacy</h2><p>Recent mail is saved on this browser for faster opening. Signing out clears saved mail.</p><label className="privacy-toggle"><input type="checkbox" checked={!alwaysLoadImages} onChange={(event) => { try { onImagePrivacyChange(!event.target.checked); setPrivacyError(""); } catch { setPrivacyError("Could not save this preference. Check browser storage permissions."); } }} />Block external images by default</label><p>Off by default. Loading external images can tell senders when you open mail. Turn on to load images only when you choose.</p><label className="privacy-toggle"><input type="checkbox" checked={blockHiddenImages} onChange={(event) => { try { onHiddenImagesChange(event.target.checked); setPrivacyError(""); } catch { setPrivacyError("Could not save this preference. Check browser storage permissions."); } }} />Block hidden images and tracking pixels</label><p>Some email images may be hidden too.</p>{privacyError && <p role="alert">{privacyError}</p>}</div>
      </section>
      <BlockedSenders accounts={accounts} />
      <NotificationSettings key={userId} />
      <section className="workspace-notifications workspace-keyboard" aria-labelledby="workspace-keyboard">
        <div><h2 id="workspace-keyboard">Keyboard</h2>
          <div className="keyboard-settings-options">
            <label className="privacy-toggle"><input type="checkbox" aria-label="Enable mail keyboard shortcuts" aria-describedby="keyboard-shortcuts-note" checked={keyboardShortcuts} onChange={event => { try { onKeyboardShortcutsChange(event.target.checked); setKeyboardError(""); } catch { setKeyboardError("Could not save this preference. Check browser storage permissions."); } }} /><span>Enable mail keyboard shortcuts<small id="keyboard-shortcuts-note">Tab and Enter always work.</small></span></label>
            <label className="privacy-toggle"><input type="checkbox" aria-label="Show extra keyboard hints" aria-describedby="keyboard-hints-note" checked={keyboardHints} onChange={event => { try { onKeyboardHintsChange(event.target.checked); setKeyboardError(""); } catch { setKeyboardError("Could not save this preference. Check browser storage permissions."); } }} /><span>Show extra keyboard hints<small id="keyboard-hints-note">Show keys beside actions and below the inbox.</small></span></label>
          </div>
          <Button variant="secondary" title="Keyboard shortcuts" onClick={onShortcutHelp}>Keyboard shortcuts</Button>
          {keyboardError && <p role="alert">{keyboardError}</p>}
        </div>
      </section>
      {userId && <SearchSettings userId={userId} />}
      {userId && <TranslationSettings userId={userId} />}
      <MailLinkSettings />
      <InstallApp />
      {userId && <AgentConnections key={userId} userId={userId} />}
      {userId && <Invitations key={userId} userId={userId} />}
      <ReleaseSettings userId={userId} focusRequest={updatesFocus} />
    </div>
  </main>;
}
