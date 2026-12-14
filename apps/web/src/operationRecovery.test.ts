import { afterEach, expect, it, vi } from "vitest";
import { ApiFailure, api, OperationQueue } from "./api";
import type { Message, Operation } from "@dakia/api-types";
const message: Message = {
  id: "same", account_id: "one", thread_id: "thread", provider_id: "opaque", folder_ids: ["INBOX"],
  sender: { name: null, email: "fixture@example.invalid" }, to: [], subject: "Private subject not stored",
  preview: "Private preview not stored", received_at: "2026-10-28T00:00:00Z", unread: true, starred: false,
  category: null, category_status: "pending", revision: 4,
};
const op: Operation = { id: "pending", account_id: "one", target_id: "same", expected_revision: 4, change: { kind: "trash" }, status: "pending", revision: 0 };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); localStorage.clear(); sessionStorage.clear(); });
it("retains a lost acknowledgement and recovers using the exact ID without another POST", async () => {
  vi.useFakeTimers();
  const queue = new OperationQueue(); queue.restore("user");
  const post = vi.spyOn(api, "operate").mockRejectedValue(new TypeError("lost response"));
  const get = vi.spyOn(api, "operationStatus").mockImplementation(async value => ({ ...value, status: "applied", revision: 6 }));
  const invalidate = vi.fn();
  const run = queue.enqueue(message, { kind: "archive" }, () => {}, invalidate);
  await vi.advanceTimersByTimeAsync(0);
  const raw = localStorage.getItem("dakia-pending-operations:user")!;
  expect(raw).not.toMatch(/Private subject|Private preview|fixture@example/);
  const [pending] = new OperationQueue().restore("user");
  expect(pending).toBeDefined(); expect(invalidate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000); await run;
  expect(post).toHaveBeenCalledTimes(1); expect(get).toHaveBeenCalledWith(pending);
  expect(new OperationQueue().restore("user")).toEqual([]);
});
it("offline outcome reads preserve optimistic state and retry reads quietly with backoff", async () => {
  vi.useFakeTimers();
  const queue = new OperationQueue(); queue.restore("user");
  const post = vi.spyOn(api, "operate").mockImplementation(async value => ({ ...value, status: "pending", revision: 5 }));
  const read = vi.spyOn(api, "operationStatus").mockRejectedValue(new TypeError("offline"));
  const update = vi.fn(), invalidate = vi.fn();
  const run = queue.enqueue(message, { kind: "archive" }, update, invalidate);
  await vi.advanceTimersByTimeAsync(7000);
  expect(update.mock.calls[0][1].folder_ids).toEqual([]);
  expect(invalidate).not.toHaveBeenCalled();
  expect(new OperationQueue().restore("user")).toHaveLength(1);
  read.mockImplementation(async value => ({ ...value, status: "applied", revision: 6 }));
  await vi.advanceTimersByTimeAsync(8000); await run;
  expect(post).toHaveBeenCalledTimes(1);
  expect(new OperationQueue().restore("user")).toEqual([]);
});
it("browser restart resumes a durable journal with only reads", async () => {
  vi.useFakeTimers();
  localStorage.setItem("dakia-pending-operations:user", JSON.stringify([op]));
  const queue = new OperationQueue(), [restored] = queue.restore("user");
  const post = vi.spyOn(api, "operate");
  vi.spyOn(api, "operationStatus").mockResolvedValue({ ...op, status: "applied", revision: 6 });
  const run = queue.resume(restored); await vi.advanceTimersByTimeAsync(1000); await run;
  expect(post).not.toHaveBeenCalled();
  expect(new OperationQueue().restore("user")).toEqual([]);
});
it("never leaks another user's pending targets", () => {
  localStorage.setItem("dakia-pending-operations:first", JSON.stringify([op]));
  expect(new OperationQueue().restore("second")).toEqual([]);
  expect(new OperationQueue().restore("first")).toEqual([op]);
});
it("removes a definitive rejected request rather than reporting it pending after reload", async () => {
  const queue = new OperationQueue(); queue.restore("user");
  vi.spyOn(api, "operate").mockRejectedValue(new ApiFailure(409, "conflict", "Refresh first"));
  await expect(queue.enqueue(message, { kind: "trash" }, () => {}, () => {})).rejects.toThrow("Refresh first");
  expect(new OperationQueue().restore("user")).toEqual([]);
});
it("reports interrupted durable failures and does not replay them", async () => {
  vi.useFakeTimers();
  localStorage.setItem("dakia-pending-operations:user", JSON.stringify([op]));
  const queue = new OperationQueue(); queue.restore("user");
  const post = vi.spyOn(api, "operate");
  vi.spyOn(api, "operationStatus").mockResolvedValue({ ...op, status: "failed", revision: 6 });
  const failure = expect(queue.resume(op)).rejects.toThrow("Move to trash could not be verified");
  await vi.advanceTimersByTimeAsync(1000); await failure;
  expect(post).not.toHaveBeenCalled();
  expect(new OperationQueue().restore("user")).toEqual([]);
});
it("a lost pre-acceptance request is read back as missing, never submitted again", async () => {
  vi.useFakeTimers();
  const queue = new OperationQueue(); queue.restore("user");
  const post = vi.spyOn(api, "operate");
  vi.spyOn(api, "operationStatus").mockRejectedValue(new ApiFailure(404, "not_found", "Operation not found"));
  const failure = expect(queue.resume(op)).rejects.toThrow("outcome is unknown");
  await vi.advanceTimersByTimeAsync(1000); await failure;
  expect(post).not.toHaveBeenCalled();
});
it("corrupt or unavailable session storage does not prevent actual operations", async () => {
  localStorage.setItem("dakia-pending-operations:user", "not json");
  const queue = new OperationQueue(); expect(queue.restore("user")).toEqual([]);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
  vi.spyOn(api, "operate").mockImplementation(async value => ({ ...value, status: "applied", revision: 5 }));
  await queue.enqueue(message, { kind: "read", value: true }, () => {}, () => {});
});
it("journals all bulk intents while limiting concurrent mutation submissions", async () => {
  const queue = new OperationQueue(); queue.restore("bulk-user");
  let active = 0, maximum = 0;
  vi.spyOn(api, "operate").mockImplementation(async value => {
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--; return { ...value, status: "applied", revision: 5 };
  });
  await Promise.all(Array.from({ length: 30 }, (_, i) => queue.enqueue({ ...message, id: `bulk-${i}` }, { kind: "archive" }, () => {}, () => {})));
  expect(maximum).toBe(6);
  expect(new OperationQueue().restore("bulk-user")).toEqual([]);
});

it("persists a whole bulk journal once before starting bounded network submissions", async () => {
  const queue = new OperationQueue(); queue.restore("bulk");
  const write = vi.spyOn(Storage.prototype,"setItem");
  let release!: () => void;
  const gate = new Promise<void>(resolve => release = resolve);
  const post = vi.spyOn(api,"operate").mockImplementation(async value => {
    expect(JSON.parse(localStorage.getItem("dakia-pending-operations:bulk")!)).toHaveLength(100);
    await gate;
    return {...value,status:"applied",revision:5};
  });
  const pending = Array.from({length:100},(_,i)=>queue.enqueue({...message,id:`bulk-${i}`},{kind:"archive"},()=>{},()=>{}));
  await vi.waitFor(()=>expect(post).toHaveBeenCalledTimes(6));
  expect(write).toHaveBeenCalledTimes(1);
  // Later requests see a smaller journal as successful operations settle.
  post.mockImplementation(async value => {await gate;return {...value,status:"applied",revision:5};});
  release();await Promise.all(pending);
  expect(new OperationQueue().restore("bulk")).toEqual([]);
});

it("exhausted verification reports an ambiguous terminal outcome and removes the journal", async () => {
  const queue = new OperationQueue(); queue.restore("user");
  vi.spyOn(api, "operate").mockImplementation(async value => ({ ...value, status: "unconfirmed", revision: 6 }));
  await expect(queue.enqueue(message, {kind:"archive"}, () => {}, () => {})).rejects.toThrow("may have completed");
  expect(new OperationQueue().restore("user")).toEqual([]);
});

it("an old owner's delayed outcome cannot modify the next owner's journal or invalidate their mail", async () => {
  vi.useFakeTimers();
  const queue = new OperationQueue(); queue.restore("first");
  vi.spyOn(api, "operate").mockImplementation(async value => ({ ...value, status: "pending", revision: 5 }));
  let finish!: (value: Operation) => void;
  const read = vi.spyOn(api, "operationStatus").mockImplementation(() => new Promise(resolve => finish = resolve));
  const invalidate = vi.fn();
  const run = queue.enqueue(message, {kind:"archive"}, () => {}, invalidate);
  await vi.advanceTimersByTimeAsync(1000);
  const [old] = new OperationQueue().restore("first");
  expect(queue.restore("second")).toEqual([]);
  finish({...old,status:"applied",revision:6}); await run;
  expect(read).toHaveBeenCalledOnce(); expect(invalidate).not.toHaveBeenCalled();
  expect(new OperationQueue().restore("second")).toEqual([]);
  expect(new OperationQueue().restore("first")).toHaveLength(1);
});

it("keeps a verified archive journalled until its saved-mail projection completes", async () => {
  let finish!: (saved: boolean) => void;
  const projected = new Promise<boolean>(resolve => finish = resolve);
  const commit = vi.fn(() => projected);
  const queue = new OperationQueue(commit); queue.restore("projection-owner");
  vi.spyOn(api, "operate").mockImplementation(async value => ({ ...value, status: "applied", revision: 5 }));
  const pending = queue.enqueue(message, { kind: "archive" }, () => {}, () => {});
  await vi.waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
  expect(commit.mock.calls[0]).toEqual([expect.objectContaining({ account_id: "one", target_id: "same" }), "projection-owner"]);
  expect(JSON.parse(localStorage.getItem("dakia-pending-operations:projection-owner")!)).toHaveLength(1);
  finish(true); await pending;
  expect(JSON.parse(localStorage.getItem("dakia-pending-operations:projection-owner")!)).toEqual([]);
});

it("retains verified intent when browser storage cannot durably project it, without another POST", async () => {
  const queue = new OperationQueue(async () => false); queue.restore("storage-unavailable-owner");
  const post = vi.spyOn(api, "operate").mockImplementation(async value => ({ ...value, status: "applied", revision: 5 }));
  await queue.enqueue(message, { kind: "archive" }, () => {}, () => {});
  const restored = new OperationQueue(), pending = restored.restore("storage-unavailable-owner");
  expect(pending).toHaveLength(1);
  vi.spyOn(api, "operationStatus").mockImplementation(async value => ({ ...value, status: "applied", revision: 5 }));
  await restored.resume(pending[0]);
  expect(post).toHaveBeenCalledTimes(1);
});

it("a confirmed Inbox restore supersedes an older archive retained for unavailable browser storage", async () => {
  const queue = new OperationQueue(async op => op.change.kind !== "archive"); queue.restore("restore-projection-owner");
  const post = vi.spyOn(api, "operate").mockImplementation(async value => ({ ...value, status: "applied", revision: value.change.kind === "archive" ? 5 : 7 }));
  await queue.enqueue(message, { kind: "archive" }, () => {}, () => {});
  expect(JSON.parse(localStorage.getItem("dakia-pending-operations:restore-projection-owner")!)).toHaveLength(1);
  await queue.enqueue(message, { kind: "move", folder_id: "INBOX" }, () => {}, () => {});
  expect(new OperationQueue().restore("restore-projection-owner")).toEqual([]);
  expect(post).toHaveBeenCalledTimes(2);
});

it("keeps the first tab recoverable when the second tab finishes first", async () => {
  vi.useFakeTimers();
  let lock = Promise.resolve();
  const request = vi.fn((_key: string, write: () => void) => lock = lock.then(write));
  vi.stubGlobal("navigator", { locks: { request } });
  const a = new OperationQueue(), b = new OperationQueue();
  a.restore("audit");
  b.restore("audit");
  const pending = () => new OperationQueue().restore("audit").map(op => op.target_id).sort();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(api, "operate").mockImplementation(async op => {
    if (op.target_id === "A") await gate;
    return { ...op, status: "applied", revision: 6 };
  });
  const first = a.enqueue({ ...message, id: "A" }, { kind: "archive" }, vi.fn(), vi.fn());
  const second = b.enqueue({ ...message, id: "B" }, { kind: "trash" }, vi.fn(), vi.fn());
  await second;
  expect(pending()).toEqual(["A"]);
  release();
  await first;
  expect(pending()).toEqual([]);
  expect(request).toHaveBeenCalledTimes(4);
});
