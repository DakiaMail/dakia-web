import { useQueries } from "@tanstack/react-query";
import type { Message } from "@dakia/api-types";
import { identity } from "./mailRows";
import { api, type ThreadSummary } from "./api";

export function threadCountBatches(rows: Message[]) {
  const accounts = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!accounts.has(row.account_id)) accounts.set(row.account_id, new Set());
    accounts.get(row.account_id)!.add(row.id);
  }
  return [...accounts].flatMap(([account, values]) => {
    const ids = [...values];
    return Array.from({ length: Math.ceil(ids.length / 50) }, (_, i) => ({ account, ids: ids.slice(i * 50, (i + 1) * 50) }));
  });
}

// Resolve off-screen matches before allowing bulk actions. Native IDs need
// no extra lookup. Never guess which messages to delete from their subject.
export async function selectionSummaries(rows: Message[], signal: AbortSignal) {
  const summaries = new Map<string, ThreadSummary>();
  for (const { account, ids } of threadCountBatches(rows.filter(m => m.thread_id?.startsWith("references:")))) {
    signal.throwIfAborted();
    const page = await api.threadCounts(account, ids, signal);
    for (const id of ids) {
      const summary = page[id];
      if (!summary || typeof summary === "number" || !summary.key) throw new Error("Missing conversation");
      summaries.set(`${account}/${id}`, summary);
    }
  }
  return summaries;
}

export function useThreadCounts(rows: Message[], frozen?: ReadonlyMap<string, ThreadSummary>) {
  const batches = threadCountBatches(rows);
  const queries = useQueries({ queries: batches.map(({ account, ids }) => ({
    queryKey: ["thread-counts", account, ids],
    queryFn: ({ signal }: { signal: AbortSignal }) => api.threadCounts(account, ids, signal),
    staleTime: 30000,
    retry: false,
  })) });
  const summaries = new Map<string, ThreadSummary>();
  queries.forEach((query, index) => {
    for (const [id, summary] of Object.entries(query.data || {})) {
      summaries.set(`${batches[index].account}/${id}`, summary);
    }
  });
  if (frozen) for (const [id, summary] of frozen) summaries.set(id, summary);
  return { ...groupThreads(rows, summaries), summaries };
}

// Input is already filtered and ordered by recency or search relevance.
// Keep real message objects for operations and reader links.
export function groupThreads(rows: Message[], summaries: ReadonlyMap<string, ThreadSummary>) {
  const first = new Map<string, Message>();
  const representative = new Map<string, string>();
  const unread = new Set<string>();
  const counts: Record<string, number> = {};
  const members = new Map<string, Message[]>();
  for (const row of rows) {
    const id = identity(row);
    const summary = summaries.get(id);
    const count = typeof summary === "number" ? summary : summary?.count;
    // Gmail's native thread ID is available before the count request finishes.
    // References roots alone are unreliable for transitive replies.
    const key = row.thread_id && !row.thread_id.startsWith("references:") ? `native:${row.thread_id}`
      : typeof summary === "object" && summary?.key ? `graph:${summary.key}` : `message:${row.id}`;
    const group = JSON.stringify([row.account_id, key]);
    if (!first.has(group)) first.set(group, row);
    const head = identity(first.get(group)!);
    representative.set(id, head);
    if (row.unread) unread.add(head);
    if (!members.has(head)) members.set(head, []);
    const size = members.get(head)!.push(row);
    counts[head] = Math.max(size, counts[head] || 0, count !== undefined && Number.isSafeInteger(count) ? count : 0);
  }
  return { messages: [...first.values()], counts, representative, unread, members };
}
