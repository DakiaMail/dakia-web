import type { Change, Message } from "@dakia/api-types";
import { identity } from "./mailRows";

export type ThreadAction = Extract<Change, { kind: "archive" | "trash" | "spam" | "star" | "read" }>;

function eligible(row: Message, change: ThreadAction) {
  const folders = row.folder_ids.map(folder => folder.replace(/^\\/, "").toLowerCase());
  switch (change.kind) {
    case "archive": return folders.includes("inbox");
    case "trash": return !folders.includes("trash");
    case "spam": return !folders.some(folder => ["sent", "trash", "spam", "junk"].includes(folder));
    default: return true;
  }
}

// Freeze the reader's account-local membership. Never match by subject or
// keep hiding a thread ID, since a later reply belongs in the inbox.
export function threadTargets(seed: Message, rows: Message[], change: ThreadAction) {
  const members = new Map([[seed.id, seed]]);
  for (const row of rows) {
    if (row.account_id !== seed.account_id) continue;
    if ((members.get(row.id)?.revision ?? -1) < row.revision) members.set(row.id, row);
  }
  return [...members.values()].filter(row => row.id === seed.id || eligible(row, change));
}

// Two rows can resolve to the same conversation. A lookup started before
// another move must neither submit it twice nor undo the newer decision.
export function unchangedTargets(rows: Message[], before: number, current: Map<string, number>) {
  return rows.filter(row => (current.get(identity(row)) ?? 0) <= before);
}
