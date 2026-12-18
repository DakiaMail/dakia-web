import { Button, Tooltip } from "@dakia/ui";
import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import type { Account, Message } from "@dakia/api-types";
import { extraApi } from "./extra-api";
import { ErrorToast, Modal } from "./ui";

// Snapshot targets when opening the dialog. Folder names belong to accounts,
// never to the currently open preview or an unrelated account's namespace.
export function MoveMessages({ messages, accounts, onMove, onClose }: {
  messages: Message[];
  accounts: Account[];
  onMove: (messages: Message[], folders: Record<string, string>) => void;
  onClose: () => void;
}) {
  const ids = [...new Set(messages.map(message => message.account_id))];
  const folders = useQueries({ queries: ids.map(id => ({
    queryKey: ["folders", id], queryFn: () => extraApi.folders(id),
  })) });
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const valid = ids.every((id, index) => folders[index].data?.includes(chosen[id]));
  return <Modal title="Move messages" onClose={onClose}>
    <form className="setup" onSubmit={event => {
      event.preventDefault();
      if (!valid) return;
      onMove(messages, chosen);
      onClose();
    }}>
      <p>{messages.length} selected messages. Choose a destination for each account.</p>
      {ids.map((id, index) => <div key={id}>
        <ErrorToast error={folders[index].error} context={accounts.find(account => account.id === id)?.display_name || id} />
        {folders[index].isPending && <p role="status">Loading folders…</p>}
        <label>Folder for {accounts.find(account => account.id === id)?.display_name || id}
          <Tooltip label="Choose destination folder"><select required value={chosen[id] || ""} disabled={!folders[index].data} onChange={event => setChosen(old => ({ ...old, [id]: event.target.value }))}>
            <option value="" disabled>Choose folder</option>
            {folders[index].data?.map(folder => <option key={folder} value={folder}>{folder}</option>)}
          </select></Tooltip>
        </label>
        {folders[index].error && <Tooltip label="Retry folders"><button type="button" onClick={() => void folders[index].refetch()}>Retry folders</button></Tooltip>}
      </div>)}
      <Button type="submit" variant="primary" title="Move" disabled={!valid}>Move</Button>
    </form>
  </Modal>;
}
