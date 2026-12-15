import { expect, test } from "vitest";
import { page } from "../browser/fixtures";
import { threadTargets, unchangedTargets } from "./threadActions";
import { identity } from "./mailRows";

const seed = { ...page.rows[0], revision: 3 };
const sibling = { ...seed, id: "older", thread_id: "different-reference", folder_ids: ["\\Inbox", "Important"] };

test("archive freezes unique inbox members of the reader graph and keeps current revisions", () => {
  const rows = [
    { ...seed, revision: 1 }, sibling, sibling,
    { ...sibling, account_id: "another", id: "foreign" },
    ...["Sent", "Archive", "Trash"].map(folder => ({ ...seed, id: folder, folder_ids: [folder] })),
  ];
  const targets = threadTargets(seed, rows, { kind: "archive" });
  rows.push({ ...seed, id: "new-reply" });
  expect(targets).toEqual([seed, sibling]);
});

test("a delayed lookup skips overlapping archives and more recent moves", () => {
  const current = new Map([[identity(seed), 1]]);
  const before = 1;
  current.set(identity(sibling), 2);
  expect(unchangedTargets([seed, sibling], before, current)).toEqual([seed]);
  current.set(identity(seed), 3);
  expect(unchangedTargets([seed, sibling], before, current)).toEqual([]);
});

test("delete, spam, star and explicit read actions share the account-local conversation", () => {
  const members = ["INBOX", "Sent", "Archive", "Trash", "Junk"].map(folder => ({ ...seed, id: folder, folder_ids: [folder] }));
  members.push({ ...seed, id: "foreign", account_id: "another" });
  expect(threadTargets(seed, members, { kind: "trash" }).map(m => m.id)).toEqual([seed.id, "INBOX", "Sent", "Archive", "Junk"]);
  expect(threadTargets(seed, members, { kind: "spam" }).map(m => m.id)).toEqual([seed.id, "INBOX", "Archive"]);
  for (const kind of ["star", "read"] as const) {
    expect(threadTargets(seed, members, { kind, value: true }).map(m => m.id)).toEqual([seed.id, "INBOX", "Sent", "Archive", "Trash", "Junk"]);
  }
});
