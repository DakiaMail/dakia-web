// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderWithUI } from "./testing/renderWithUI";
import { accounts, page } from "../browser/fixtures";
import { App } from "./App";
import { AppUpdateProvider } from "./AppUpdate";
import { InstallProvider } from "./InstallApp";
import { localMailCache } from "./localMailCache";
import type { Operation } from "@dakia/api-types";

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
afterEach(async () => {
  cleanup(); client.clear(); await localMailCache.clear();
  vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear();
});
function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

it.each([
  ["Archive conversation", "grouped"],
  ["Archive conversation", "native"],
  ["Archive conversation", "native-new-reply"],
  ["Archive conversation", "native-partial"],
  ["Archive conversation", "archive"],
  ["Move conversation to trash", "trash"],
  ["Move conversation to spam", "spam"],
  ["Star conversation", "star"],
  ["Archive conversation", "lookup-error"],
  ["Move conversation to trash", "new-reply"],
  ["Move conversation to trash", "partial"],
  ["Move conversation to trash", "overlap"],
])("%s handles %s while lookup, writes and stale refreshes overlap", async (label, kind) => {
  const members = ["Newest", "Older"].map((subject, i) => ({ ...page.rows[0], id: String(i), subject, thread_id: "references:" + i, unread: false, starred: false, revision: 1 }));
  const native = kind.startsWith("native");
  if (native) for (const member of members) member.thread_id = "gmail-thread:123";
  const lookup = gate(), provider = gate();
  const writes: Operation[] = [];
  const archived = new Set<string>();
  vi.stubGlobal("EventSource", class extends EventTarget { close() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(700);
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input, location.origin), path = url.pathname;
    if (path === "/api/session") return Response.json({ user_id: "thread-test", csrf_token: "fixture" });
    if (path === "/api/accounts") return Response.json([accounts[0]]);
    if (path.endsWith("/mailbox-counts")) return Response.json({ starred: 0, attention: 0 });
    if (path === "/api/search") return Response.json({ ...page, rows: url.searchParams.has("attention") ? [] : members.filter(row => !archived.has(row.id)), continuation: null });
    if (path.endsWith("/thread-counts")) {
      if (native) return Response.json({ 0: { key: "0", count: 1 }, 1: { key: "1", count: kind === "native-partial" ? 3 : 1 } });
      const summary = kind === "grouped" ? { key: "shared", count: 2 } : 2;
      return Response.json({ 0: summary, 1: summary });
    }
    if (path.endsWith("/conversation")) {
      await lookup.wait;
      if (kind === "lookup-error") return Response.json({ code: "missing" }, { status: 404 });
      const rows = kind === "partial" || kind === "native" || kind === "native-partial" ? members.slice(0, 1)
        : kind === "native-new-reply" ? [members[0], { ...members[0], id: "reply" }]
        : kind === "new-reply" ? [...members, { ...members[0], id: "reply" }] : members;
      return Response.json({ rows, complete: true, continuation: null });
    }
    if (path.endsWith("/operations")) {
      const op = JSON.parse(String(init.body)) as Operation;
      writes.push(op);
      await provider.wait;
      if (kind === "native") archived.add(op.target_id);
      return Response.json({ ...op, status: !native && op.target_id === "1" ? "failed" : "applied", revision: 2 });
    }
    return Response.json([]);
  });
  renderWithUI(<QueryClientProvider client={client}><AppUpdateProvider><InstallProvider><App /></InstallProvider></AppUpdateProvider></QueryClientProvider>);
  const buttons = await screen.findAllByRole("button", { name: label });
  if (kind === "grouped" || native) expect(buttons).toHaveLength(1);
  fireEvent.click(buttons[0]);
  if (kind === "star") expect(screen.getByRole("button", { name: "Unstar conversation" })).toBeTruthy();
  else expect(screen.queryByText("Newest")).toBeNull();
  if (kind === "overlap") fireEvent.click(await screen.findByRole("button", { name: label }));
  expect(writes).toHaveLength(0);
  if (kind !== "grouped") lookup.release();
  if (["lookup-error", "partial", "new-reply", "native-new-reply", "native-partial"].includes(kind)) {
    await screen.findByRole("alert");
    expect(screen.getByText("Newest")).toBeTruthy();
    expect(writes).toHaveLength(0);
    return;
  }
  await waitFor(() => expect(writes.map(op => op.target_id).sort()).toEqual(["0", "1"]));
  const expected = kind === "overlap" ? "trash" : kind === "grouped" || native ? "archive" : kind;
  expect(writes.every(op => op.change.kind === expected)).toBe(true);
  if (kind === "star") expect(screen.getAllByRole("button", { name: "Unstar conversation" })).toHaveLength(2);
  else expect(screen.queryByText("Older")).toBeNull();
  provider.release();
  if (native) {
    await waitFor(() => expect(archived.size).toBe(2));
    await act(async () => { await client.invalidateQueries({ queryKey: ["mail"] }); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Newest")).toBeNull();
    expect(screen.queryByText("Older")).toBeNull();
    return;
  }
  await screen.findByRole("alert");
  await screen.findByText("Older");
  await act(async () => { await client.invalidateQueries({ queryKey: ["mail"] }); });
  if (kind === "star") {
    expect(screen.getAllByRole("button", { name: "Unstar conversation" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Star conversation" })).toHaveLength(1);
  } else expect(screen.queryByText("Newest")).toBeNull();
  expect(writes).toHaveLength(2);
});
