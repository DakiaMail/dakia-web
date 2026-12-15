import { page } from "../browser/fixtures";
import { groupThreads } from "./useThreadCounts";
import { identity } from "./mailRows";
import { collectMatchingMail } from "./collectMatchingMail";
import { describe, expect, it } from "vitest";
import { emptySelection, reconcileSelection, selectMail, selectionMembers } from "./selection";

const order = ["work/a", "personal/a", "work/c", "work/d", "work/e"];
const fresh = () => emptySelection("inbox", "list");
const keys = (state: ReturnType<typeof fresh>) => [...state.checked].sort();

describe("visible mail range selection", () => {
  it("starts safely without an anchor and ignores unknown targets", () => {
    const state = selectMail(fresh(), order, order[2], true, true);
    expect(keys(state)).toEqual([order[2]]);
    expect(state.anchor).toBe(order[2]);
    expect(selectMail(state, order, "missing", true, true)).toBe(state);
  });
  it("selects inclusive forward and reversed ranges without moving the anchor", () => {
    let state = selectMail(fresh(), order, order[2], false, true);
    state = selectMail(state, order, order[4], true, true);
    state = selectMail(state, order, order[0], true, true);
    expect(keys(state)).toEqual([...order].sort());
    expect(state.anchor).toBe(order[2]);
  });
  it("removes a checked target's range and preserves unrelated selection", () => {
    let state = selectMail(fresh(), order, order[4], false, true);
    state = selectMail(state, order, order[0], false, true);
    state = selectMail(state, order, order[2], true, true);
    state = selectMail(state, order, order[1], true, false);
    expect(keys(state)).toEqual([order[2], order[4]].sort());
    expect(state.anchor).toBe(order[0]);
    expect(keys(selectMail(state, order, order[4], false, false))).toEqual([order[2]]);
  });
  it("uses supplied display order, not ids or account ordering", () => {
    const display = [order[4], order[2], order[0], order[3], order[1]];
    const state = selectMail(selectMail(fresh(), display, order[2], false, true), display, order[3], true, true);
    expect(keys(state)).toEqual([order[0], order[2], order[3]].sort());
  });
  it("resets checks and anchor on mailbox or filter changes", () => {
    const state = selectMail(fresh(), order, order[0], false, true);
    expect(reconcileSelection(state, order, "search", "list")).toEqual(emptySelection("search", "list"));
  });
  it("preserves checks but resets the anchor on presentation changes", () => {
    const state = selectMail(fresh(), order, order[0], false, true);
    const next = reconcileSelection(state, order, "inbox", "smart");
    expect(keys(next)).toEqual([order[0]]);
    expect(next.anchor).toBeNull();
  });
  it("prunes removed rows and invalid anchors but preserves pagination and reordering", () => {
    const state = selectMail(fresh(), order, order[0], false, true);
    expect(reconcileSelection(state, [...order].reverse(), "inbox", "list")).toBe(state);
    expect(reconcileSelection(state, [...order, "work/f"], "inbox", "list")).toBe(state);
    const next = reconcileSelection(state, order.slice(1), "inbox", "list");
    expect(keys(next)).toEqual([]);
    expect(next.anchor).toBeNull();
    expect(keys(selectMail(next, order.slice(1), order[3], true, true))).toEqual([order[3]]);
  });
  it("never mutates previous checkmarks", () => {
    const state = selectMail(fresh(), order, order[0], false, true);
    selectMail(state, order, order[4], true, true);
    expect(keys(state)).toEqual([order[0]]);
  });
});

it("deselects all frozen members across a range without including a later head", () => {
  const members = new Map([["new", ["old", "older"]], ["b", ["b", "reply"]]]);
  const rows = ["new", "b"];
  const first = selectMail(fresh(), rows, "new", false, true, members);
  const expanded = selectMail(first, rows, "b", true, true, members);
  expect(keys(expanded)).toEqual(["b", "old", "older", "reply"]);
  expect(keys(selectMail(expanded, rows, "b", true, false, members))).toEqual([]);
});

it("unchecking one conversation removes even offscreen matches after a new reply", async () => {
  const rows = [false, true].map((unread, i) => ({
    ...page.rows[0], id: String(i), account_id: "work", thread_id: "gmail-thread:123",
    unread, received_at: "2025-01-01T00:00:00Z",
  }));
  const matches = await collectMatchingMail(async token => ({
    ...page, rows: [rows[token ? 1 : 0]], continuation: token ? null : "next", pending: false,
    coverage: [{ account_id: "work", folder_ids: ["INBOX"], state: "complete", error: null }],
  }), ["work"], new AbortController().signal);
  const grouped = groupThreads([{ ...rows[0], id: "new" }, ...matches], new Map());
  const ids = matches.map(identity);
  const members = selectionMembers(ids, grouped.representative);
  const visible = grouped.messages.map(identity);
  expect(visible).toEqual(["work/new"]);
  expect(grouped.unread.has(visible[0])).toBe(true);
  const state = reconcileSelection({ ...fresh(), checked: new Set(ids) }, ids, "inbox", "list");
  const cleared = selectMail(state, visible, visible[0], false, false, members);
  expect(keys(cleared)).toEqual([]);
  expect(keys(selectMail(cleared, visible, visible[0], false, true, members))).toEqual(ids);
});
