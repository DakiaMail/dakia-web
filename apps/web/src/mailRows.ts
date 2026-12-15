import type { Message, SearchMetadata } from "@dakia/api-types";

export const identity = (message: Message) => `${message.account_id}/${message.id}`;
export const TOP_MATCHES_LIMIT = 3;

export interface MailSearchSections {
  topMatches: Message[];
  recent: Message[];
}

function sortByReceivedDesc(rows: Message[]): Message[] {
  return [...rows]
    .map(message => {
      const parsed = Date.parse(message.received_at);
      return { message, timestamp: Number.isFinite(parsed) ? parsed : -Infinity };
    })
    .sort((a, b) => (a.timestamp === b.timestamp ? 0 : a.timestamp > b.timestamp ? -1 : 1))
    .map(({ message }) => message);
}

// Each federated page is sorted independently, not relative to earlier pages.
// Merge the complete loaded set before list virtualization.
export function mailRows(pages: { rows: Message[], cache_preview?: boolean | null, coverage?: { state: string }[], search?: SearchMetadata | null }[], overrides: Record<string, Message>, conversations = false): Message[] {
  const unique = new Map<string, Message>();
  const complete = pages.filter(p => p.coverage).at(-1)?.coverage?.every(c => c.state === "complete");
  const ranked=pages.some(p=>p.search?.ranked);
  const scores=new Map<string,number>();
  for (const page of pages) for (const match of page.search?.matches||[]) {
    if (Number.isFinite(match.score)) scores.set(`${match.account_id}/${match.message_id}`,Math.max(scores.get(`${match.account_id}/${match.message_id}`)??-Infinity,match.score));
  }
  // Live rows win. Only complete coverage can discard preview-only positives.
  for (const page of [...pages.filter(p => !p.cache_preview), ...pages.filter(p => p.cache_preview && (!complete || p.search?.ranked))]) {
    for (const message of page.rows) {
      const key = identity(message);
      if (!unique.has(key)) unique.set(key, overrides[key] || message);
    }
  }
  return [...unique.values()]
    .map(message => {
      const parsed = Date.parse(conversations ? message.classification?.conversation_at ?? message.received_at : message.received_at);
      return { message, timestamp: Number.isFinite(parsed) ? parsed : -Infinity };
    })
    // Stable ties preserve the API's existing account/keyset order. Invalid
    // timestamps stay at the end without making the comparator return NaN.
    .sort((a,b)=>{
      if (ranked) {
        const left=scores.get(identity(a.message))??-Infinity;
        const right=scores.get(identity(b.message))??-Infinity;
        if(left!==right)return left>right?-1:1;
      }
      return a.timestamp===b.timestamp?0:a.timestamp>b.timestamp?-1:1;
    })
    .map(({ message }) => message);
}

// Split ranked free-text search results into a compact relevance-ordered
// "Top matches" group followed by the remaining results in strict reverse
// chronological order. Unranked views return a single chronological stream.
export function mailSearchSections(
  rows: Message[],
  pages: { search?: SearchMetadata | null }[],
  limit = TOP_MATCHES_LIMIT,
): MailSearchSections {
  const chronological = sortByReceivedDesc(rows);
  const ranked = pages.some(p => p.search?.ranked);
  if (!ranked || limit <= 0 || chronological.length <= limit) {
    return { topMatches: [], recent: chronological };
  }
  const scores = new Map<string, number>();
  for (const page of pages) {
    for (const match of page.search?.matches || []) {
      if (Number.isFinite(match.score)) {
        const key = `${match.account_id}/${match.message_id}`;
        scores.set(key, Math.max(scores.get(key) ?? -Infinity, match.score));
      }
    }
  }
  const scored = chronological
    .map(message => {
      const score = scores.get(identity(message));
      const parsed = Date.parse(message.received_at);
      return {
        message,
        score: score ?? -Infinity,
        hasScore: score !== undefined,
        timestamp: Number.isFinite(parsed) ? parsed : -Infinity,
      };
    })
    .filter(item => item.hasScore)
    .sort((a, b) => {
      if (a.score !== b.score) return a.score > b.score ? -1 : 1;
      return a.timestamp === b.timestamp ? 0 : a.timestamp > b.timestamp ? -1 : 1;
    });
  if (!scored.length) {
    return { topMatches: [], recent: chronological };
  }
  const topMatches = scored.slice(0, limit).map(item => item.message);
  const topKeys = new Set(topMatches.map(identity));
  const recent = chronological.filter(message => !topKeys.has(identity(message)));
  if (!recent.length) {
    return { topMatches: [], recent: chronological };
  }
  return { topMatches, recent };
}
