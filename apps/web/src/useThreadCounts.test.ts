import { expect, test } from "vitest";
import type { Message } from "@dakia/api-types";
import { groupThreads, threadCountBatches } from "./useThreadCounts";

test("thread count batches deduplicate IDs, isolate accounts and cap request sizes", () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({ account_id: "work", id: String(i) } as Message));
  const batches = threadCountBatches([...rows, rows[0], { ...rows[0], account_id: "personal" }]);
  expect(batches.map(batch => [batch.account, batch.ids.length])).toEqual([["work", 50], ["work", 1], ["personal", 1]]);
  expect(threadCountBatches([])).toEqual([]);
});

test("one Gmail row survives across pages, with unread state and account isolation", () => {
  const members = Array.from({ length: 11 }, (_, i) => ({
    account_id: "work", id: String(i), thread_id: "gmail-thread:123", unread: i > 0, subject: "Receipt",
  } as Message));
  const other = { ...members[0], account_id: "personal" };
  const unrelated = { ...members[0], id: "another", thread_id: "gmail-thread:456" };
  const result = groupThreads([...members, other, unrelated], new Map());
  expect(result.messages).toEqual([members[0], other, unrelated]);
  expect(result.counts["work/0"]).toBe(11);
  expect(result.unread).toEqual(new Set(["work/0"]));
  expect(result.representative.get("work/10")).toBe("work/0");
  expect(members[0].unread).toBe(false);
});

test("reader membership joins different reply roots and keeps the best ranked match", () => {
  const rows = ["best", "recent", "unrelated", "unknown"].map(id => ({
    id, account_id: "work", thread_id: "references:" + id, subject: "Receipt",
  } as Message));
  const result = groupThreads(rows, new Map([
    ["work/best", { key: "root", count: 4 }],
    ["work/recent", { key: "root", count: 4 }],
    ["work/unrelated", { key: "other", count: 4 }],
  ]));
  expect(result.messages).toEqual([rows[0], rows[2], rows[3]]);
  expect(result.counts["work/best"]).toBe(4);
  expect(groupThreads(rows, new Map(rows.map(m => ["work/" + m.id, 4]))).messages).toEqual(rows);
});
