import { Button, Tooltip } from "@dakia/ui";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Account, ConnectAccount, DiscoveryResult } from "@dakia/api-types";
import { request, api } from "./api";
import { Modal, ErrorNotice } from "./ui";
import gmailLogo from "./gmail-logo.png";
function GmailLogo() {
  return <img src={gmailLogo} className="provider-logo" alt="" aria-hidden="true" />;
}
export function AccountSetup({
  onClose,
  account,
}: {
  onClose: () => void;
  account?: Account | null;
}) {
  const client = useQueryClient();
  const [selectedProvider, setProvider] = useState<Account["provider"]>(
    account?.provider || "imap",
  );
  const [gmailEnabled, setGmailEnabled] = useState<boolean | null>(null);
  const [gmailFailed, setGmailFailed] = useState(false);
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [microsoftEnabled, setMicrosoftEnabled] = useState<boolean | null>(null);
  const [microsoftFailed, setMicrosoftFailed] = useState(false);
  const [appPassword, setAppPassword] = useState(false);
  useEffect(() => {
    let active = true;
    setGmailEnabled(null);
    setMicrosoftEnabled(null); setMicrosoftFailed(false);
    setGmailFailed(false);
    void request<{ enabled: boolean }>("/accounts/gmail").then((result) => {
      if (typeof result.enabled !== "boolean") throw new Error("Invalid sign-in status");
      if (active) setGmailEnabled(result.enabled);
    }).catch(() => { if (active) setGmailFailed(true); });
    void request<{ enabled: boolean }>("/accounts/microsoft").then((result) => {
      if (typeof result.enabled !== "boolean") throw new Error("Invalid sign-in status");
      if (active) setMicrosoftEnabled(result.enabled);
    }).catch(() => { if (active) setMicrosoftFailed(true); });
    return () => { active = false; };
  }, [statusAttempt]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState<string>();
  const [existingId, setExistingId] = useState(account?.id);
  const [email, setEmail] = useState(account?.email || "");
  const [discovered, setDiscovered] = useState<DiscoveryResult | null>(null);
  const settings = discovered && "imap_host" in discovered ? discovered : null;
  const discoveredMicrosoft = discovered?.provider === "microsoft" && !settings;
  const gmailAddress = /^[^\s@]+@(gmail\.com|googlemail\.com)$/i.test(email.trim());
  let provider = selectedProvider;
  if (selectedProvider === "imap") {
    if (discoveredMicrosoft) provider = "microsoft";
    else if (gmailAddress || settings?.provider === "gmail") provider = "gmail";
  }
  const googleSignIn = provider === "gmail" && gmailEnabled === true && !appPassword;
  const microsoftSignIn = provider === "microsoft" && microsoftEnabled === true;
  const signIn = googleSignIn || microsoftSignIn;
  const checkingSignIn = (provider === "gmail" && gmailEnabled === null && !gmailFailed && !appPassword) || (provider === "microsoft" && microsoftEnabled === null && !microsoftFailed);
  const gmailUnavailable = provider === "gmail" && !appPassword && gmailEnabled !== true;
  const microsoftUnavailable = provider === "microsoft" && microsoftEnabled !== true;
  const [manual, setManual] = useState(false);
  const [discovery, setDiscovery] = useState<"missing" | "failed">();
  const [discoveryAttempt, setDiscoveryAttempt] = useState(0);
  const [discovering, setDiscovering] = useState(false);
  const [fields, setFields] = useState({ imap_host: "", imap_port: 993, imap_tls: "implicit", smtp_host: "", smtp_port: 465, smtp_tls: "implicit", username: "" });
  const generation = useRef(0);
  useEffect(() => {
    const version = ++generation.current;
    const controller = new AbortController();
    if (provider !== "imap" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || manual || saved) {
      setDiscovering(false);
      return;
    }
    setDiscovery(undefined);
    setDiscovering(true);
    const timer = window.setTimeout(async () => {
      try {
        const found = await api.discover(email, controller.signal);
        if (version !== generation.current) return;
        if (found && "imap_host" in found) {
          setDiscovered(found);
          setFields(found);
        } else if (found?.provider === "microsoft" && !existingId) {
          setDiscovered(found);
        } else {
          setDiscovered(null);
          setDiscovery("missing");
        }
      } catch {
        if (version === generation.current) setDiscovery("failed");
      } finally {
        if (version === generation.current) setDiscovering(false);
      }
    }, 500);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [email, provider, manual, saved, discoveryAttempt, existingId]);
  function editSettings() {
    ++generation.current;
    setDiscovering(false);
    setManual(true);
  }
  async function connect(form: HTMLFormElement) {
    if (gmailUnavailable || microsoftUnavailable || checkingSignIn || busy || discovering) return;
    setBusy(true);
    setError(undefined);
    const data = new FormData(form);
    const str = (key: string) => String(data.get(key) || "");
    try {
      if (signIn) {
        const path = microsoftSignIn ? "/accounts/microsoft" : "/accounts/gmail";
        const result = await request<{ url: string }>(path, {
          method: "POST",
          body: JSON.stringify({ email: str("email"), display_name: str("display_name"), account_id: existingId || null }),
        });
        window.location.assign(result.url);
        return;
      }
      let id = saved;
      if (!id) {
        const payload: ConnectAccount = {
          email: str("email"),
          display_name: str("display_name"),
          provider: provider === "gmail" ? "gmail" : settings?.provider || "imap",
          username: str("username") || str("email"),
          password: str("password"),
          imap_host: provider === "gmail" ? "imap.gmail.com" : str("imap_host"),
          imap_port: provider === "gmail" ? 993 : Number(str("imap_port")),
          imap_tls:
            provider === "gmail"
              ? "implicit"
              : (str("imap_tls") as ConnectAccount["imap_tls"]),
          smtp_host: provider === "gmail" ? "smtp.gmail.com" : str("smtp_host"),
          smtp_port: provider === "gmail" ? 587 : Number(str("smtp_port")),
          smtp_tls:
            provider === "gmail"
              ? "starttls"
              : (str("smtp_tls") as ConnectAccount["smtp_tls"]),
        };
        const result = existingId
          ? await api.reconnect(existingId, payload)
          : await api.connect(payload);
        id = result.id;
        setExistingId(id);
        setSaved(id);
        (form.elements.namedItem("password") as HTMLInputElement).value = "";
      }
      await api.probe(id);
      await client.invalidateQueries({ queryKey: ["accounts"] });
      onClose();
    } catch (e) {
      setError(e);
      await client.invalidateQueries({ queryKey: ["accounts"] });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={account ? "Reconnect account" : "Connect an account"}
      className="account-setup"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="setup"
        onSubmit={(e) => {
          e.preventDefault();
          void connect(e.currentTarget);
        }}
      >
        <ErrorNotice error={error} />
        {provider === "imap" && <Button variant="secondary" type="button" disabled={busy || !!saved} onClick={() => { setProvider("gmail"); setAppPassword(false); }}><GmailLogo /> Connect Gmail</Button>}
        <label>
          Provider
          <Tooltip label="Email provider"><select
            value={provider}
            disabled={busy || !!saved}
            onChange={(e) => {
              const next = e.target.value as Account["provider"];
              if (discoveredMicrosoft) {
                if (next === "imap" && discovered.source === "mx") editSettings();
                setDiscovered(null);
              }
              setProvider(next);
              setAppPassword(false);
            }}
          >
            <option value="gmail">Gmail</option>
            <option value="microsoft">Microsoft (Outlook / Microsoft 365)</option>
            <option value="imap">Automatic</option>
          </select></Tooltip>
        </label>
        <label>
          Account name
          <input
            name="display_name"
            defaultValue={account?.display_name}
            required
            placeholder="Personal"
            disabled={busy || !!saved}
          />
        </label>
        <label>
          Email
          <input
            name="email"
            value={email}
            onChange={(e) => {
              ++generation.current;
              setEmail(e.target.value);
              setAppPassword(false);
              setDiscovery(undefined);
              setDiscovered(null);
              setManual(false);
              setFields({ imap_host: "", imap_port: 993, imap_tls: "implicit", smtp_host: "", smtp_port: 465, smtp_tls: "implicit", username: "" });
            }}
            type="email"
            required
            autoComplete="username"
            disabled={busy || !!saved}
          />
        </label>
        {provider === "gmail" && <Button variant="tertiary" type="button" className="gmail-alternative" disabled={busy || !!saved} onClick={() => setAppPassword(!appPassword)}>{appPassword ? "Use Google sign-in instead" : "Use app password instead"}</Button>}
        {checkingSignIn && <p role="status">Checking sign-in options…</p>}
        {provider === "gmail" && !appPassword && gmailFailed && <p role="alert">Couldn’t check Google sign-in. <Button variant="secondary" type="button" onClick={() => setStatusAttempt(value => value + 1)}>Try again</Button></p>}
        {provider === "gmail" && !appPassword && gmailEnabled === false && <p role="alert">Google sign-in isn’t set up on this Dakia instance.</p>}
        {provider === "microsoft" && microsoftFailed && <p role="alert">Couldn’t check Microsoft sign-in. <Button variant="secondary" type="button" onClick={() => setStatusAttempt(value => value + 1)}>Try again</Button></p>}
        {microsoftUnavailable && microsoftEnabled === false && (
          <p role="status">
            Microsoft accounts aren’t supported on this instance yet.{" "}
            <a href="https://github.com/DakiaMail/dakia-web/blob/main/docs/microsoft-oauth.md#operator-setup" target="_blank" rel="noopener noreferrer">
              Microsoft setup guide
            </a>
          </p>
        )}
        {provider !== "microsoft" && (provider !== "gmail" || appPassword) && !checkingSignIn && <label>
          {provider === "gmail" ? "App password" : "Password"}
          <input
            name="password"
            type="password"
            required={!saved}
            autoComplete="new-password"
            disabled={busy || !!saved}
          />
        </label>
        }
        {provider === "imap" && (
          <>
            {discovering && <p role="status">Finding server settings…</p>}
            {!manual && discovery === "missing" && <p role="status">Enter server settings for this provider.</p>}
            {!manual && discovery === "failed" && <p role="alert">Couldn’t find server settings. <Button variant="secondary" type="button" onClick={() => setDiscoveryAttempt(value => value + 1)}>Try again</Button></p>}
            {settings && !manual && <p role="status">Server settings found <Button variant="secondary" title="Edit settings" type="button" disabled={busy || !!saved} onClick={editSettings}>Edit settings</Button></p>}
            {!manual && !settings && !discovering && <Button variant="secondary" title="Enter server settings" type="button" disabled={busy || !!saved} onClick={editSettings}>Enter server settings</Button>}
            {manual && !settings && <p>Enter your email provider’s server settings.</p>}
            <div hidden={!manual}>
            <label>
              Username
              <input name="username" autoComplete="off" value={fields.username} disabled={busy || !!saved} onChange={(e) => setFields({ ...fields, username: e.target.value })} />
            </label>
            {(["imap", "smtp"] as const).map((kind) => (
              <fieldset key={kind}>
                <legend>{kind.toUpperCase()}</legend>
                <label>
                  Host
                  <input name={`${kind}_host`} required disabled={busy || !!saved} value={fields[`${kind}_host`]} onChange={(e) => setFields({ ...fields, [`${kind}_host`]: e.target.value })} />
                </label>
                <label>
                  Port
                  <input
                    name={`${kind}_port`}
                    type="number"
                    min="1"
                    max="65535"
                    value={fields[`${kind}_port`]}
                    disabled={busy || !!saved}
                    onChange={(e) => setFields({ ...fields, [`${kind}_port`]: Number(e.target.value) })}
                    required
                  />
                </label>
                <label>
                  Encryption
                  <Tooltip label={`${kind.toUpperCase()} security`}><select name={`${kind}_tls`} value={fields[`${kind}_tls`]} disabled={busy || !!saved} onChange={(e) => setFields({ ...fields, [`${kind}_tls`]: e.target.value })}>
                    <option value="implicit">TLS</option>
                    <option value="starttls">Required STARTTLS</option>
                  </select></Tooltip>
                </label>
              </fieldset>
            ))}
            </div>
          </>
        )}
        <footer>
          {saved && (
            <Button variant="secondary" title="Edit connection"
              type="button"
              disabled={busy}
              onClick={() => setSaved(undefined)}
            >
              Edit connection
            </Button>
          )}
          <Button type="submit" variant="primary" title="Connect account" disabled={busy || gmailUnavailable || checkingSignIn || microsoftUnavailable || discovering || (provider === "imap" && !settings && !manual)}>
            {busy
              ? signIn ? `Opening ${microsoftSignIn ? "Microsoft" : "Google"}…` : "Checking connection…"
              : microsoftSignIn
                ? "Continue with Microsoft"
              : provider === "gmail" && !appPassword
                ? <><GmailLogo /> Connect Gmail</>
              : saved
                ? "Retry connection"
                : "Connect account"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
