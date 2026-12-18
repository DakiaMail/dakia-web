import { Button, Disclosure, InlineNotice, Tooltip } from "@dakia/ui";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Account, MailboxSettings } from "@dakia/api-types";
import { api, ApiFailure } from "./api";
import { extraApi } from "./extra-api";
import { Modal } from "./ui";
export function MailboxSettingsDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const client = useQueryClient();
  const returnToForm = useRef(false);
  const settings = useQuery({ queryKey: ["mailbox-settings", account.id], queryFn: () => api.mailboxSettings(account.id) });
  const folders = useQuery({ queryKey: ["folders", account.id], queryFn: () => extraApi.folders(account.id) });
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  return <Modal title={`Mailbox settings: ${account.display_name}`} onClose={() => { if (!busy) onClose(); }}>
    {error != null && <InlineNotice error>{error instanceof ApiFailure && error.code === "invalid_send_as"
      ? "Enter up to 50 distinct email addresses. Leave out your main address."
      : "Couldn’t save mailbox settings. Try again."}</InlineNotice>}
    {(settings.isError || folders.isError) && <InlineNotice error action={<Button variant="tertiary" onClick={() => {
      returnToForm.current = !settings.data || !folders.data;
      if (settings.isError) void settings.refetch();
      if (folders.isError) void folders.refetch();
    }}>Retry</Button>}>{settings.isError ? "Couldn’t load mailbox settings" : "Couldn’t load folder choices"}</InlineNotice>}
    {settings.data ? <form className="setup" onSubmit={async (event) => {
      event.preventDefault();
      if (!folders.data) return;
      const data = new FormData(event.currentTarget);
      const folder = (key: string) => String(data.get(key) || "") || null;
      const payload: MailboxSettings = {
        full_imap_exposure_confirmed: data.get("exposure") === "on",
        sent_folder: folder("sent_folder"), archive_folder: folder("archive_folder"), trash_folder: folder("trash_folder"),
        received_cache_budget: Number(data.get("cache")) * 1024 * 1024,
        send_as: String(data.get("send_as") || "").split(/[,\n]/).map(address => address.trim()).filter(Boolean),
      };
      setBusy(true); setError(undefined);
      try {
        const updated = await api.configureMailbox(account.id, payload);
        client.setQueryData(["mailbox-settings", account.id], updated);
        onClose();
      }
      catch (error) { setError(error); }
      finally { setBusy(false); }
    }}>
      {(["sent_folder", "archive_folder", "trash_folder"] as const).map((key) => <label key={key} htmlFor={`mailbox-${key}`}>
        {key === "sent_folder" ? "Sent folder" : key === "archive_folder" ? "Archive folder" : "Trash folder"}
        <Tooltip label={key === "sent_folder" ? "Sent folder" : key === "archive_folder" ? "Archive folder" : "Trash folder"} key={folders.data ? "loaded" : "waiting"}><select id={`mailbox-${key}`} name={key} defaultValue={settings.data[key] || ""} disabled={busy || !folders.data}
          ref={node => { if (node && key === "sent_folder" && folders.data && returnToForm.current) {
            returnToForm.current = false;
            if (document.activeElement === document.body || document.activeElement?.matches('[role="dialog"]')) node.focus();
          } }}>
          <option value="">Automatic discovery</option>
          {settings.data[key] && !folders.data?.includes(settings.data[key]) && <option value={settings.data[key]}>{settings.data[key]}</option>}
          {folders.data?.map((folder) => <option key={folder} value={folder}>{folder}</option>)}
        </select></Tooltip>
      </label>)}
      {!folders.data && !folders.isError && <InlineNotice>Loading folder choices…</InlineNotice>}
      {account.provider === "gmail" && <label className="checkbox-label">
        <input type="checkbox" name="exposure" defaultChecked={settings.data.full_imap_exposure_confirmed} disabled={busy} />
        I checked Gmail settings: all labels are shown in IMAP and folder message limits are disabled.
      </label>}
      {account.provider === "imap" && <label>
        <span id="mailbox-send-as-label">Send-as addresses</span>
        <textarea name="send_as" rows={3} spellCheck={false} autoCapitalize="none"
          aria-labelledby="mailbox-send-as-label" aria-describedby="mailbox-send-as-help" defaultValue={settings.data.send_as?.join("\n")} disabled={busy} />
        <span id="mailbox-send-as-help">One address per line. Use addresses your mail provider allows this mailbox to send from.</span>
      </label>}
      <Disclosure label="Storage"><label>Older message cache (MiB)
        <input type="number" name="cache" min="1" max="4095" required defaultValue={Math.floor(settings.data.received_cache_budget / 1024 / 1024)} disabled={busy} />
      </label>
      <p>Message bodies from the last 90 days are stored separately from this limit.</p></Disclosure>
      <footer><Button type="submit" variant="primary" title="Save settings" disabled={busy || !folders.data}>{busy ? "Saving…" : "Save settings"}</Button></footer>
    </form> : !settings.isError && !folders.isError && <InlineNotice>Loading mailbox settings…</InlineNotice>}
  </Modal>;
}
