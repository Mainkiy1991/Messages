import type { ChatMessage } from "./chat-controller.js";

export type SearchMatch = { messageId: string; start: number; end: number };
export type SearchTextPart = {
  type: "text" | "link";
  value: string;
  href?: string;
};
export type SearchSegment = {
  value: string;
  href?: string;
  match?: SearchMatch;
};

export type SearchLoadChat = {
  messages: readonly ChatMessage[];
  hasMore?: boolean;
  cleared?: boolean;
  historyLoadFailed?: boolean;
};

export type SearchLoadResult = {
  pages: number;
  canContinue: boolean;
  failed: boolean;
  stopped:
    "closed" | "unavailable" | "limit" | "history" | "stalled" | "complete";
};

export function shouldShowSearchContinue(input: {
  hasMore: boolean;
  loading: boolean;
  cleared: boolean;
  validQuery: boolean;
  result: "pending" | "found" | "empty" | "failed";
}): boolean {
  return (
    input.hasMore &&
    !input.loading &&
    !input.cleared &&
    input.validQuery &&
    input.result !== "pending"
  );
}

export async function runChatSearchLoad(input: {
  getChat: () => SearchLoadChat | undefined;
  loadPage: () => Promise<void>;
  isCurrent: () => boolean;
  getQuery: () => string;
  hasNavigatedToFirst: (query: string) => boolean;
  applyMatches: (
    query: string,
    matches: SearchMatch[],
    goToFirst: boolean,
  ) => void;
  mode: "automatic" | "continue";
  maxPages?: number;
}): Promise<SearchLoadResult> {
  const maxPages = input.maxPages ?? 10;
  const maxMessages = input.mode === "automatic" ? 500 : undefined;
  let pages = 0;
  let failed = false;
  let stopped: SearchLoadResult["stopped"] = "complete";
  const visited = new Set<string>();
  while (pages < maxPages) {
    if (!input.isCurrent()) {
      stopped = "closed";
      break;
    }
    const chat = input.getChat();
    if (!chat || chat.cleared || !chat.hasMore) {
      stopped = "unavailable";
      break;
    }
    if (maxMessages !== undefined && chat.messages.length >= maxMessages) {
      stopped = "limit";
      break;
    }
    const oldOldestId = chat.messages[0]?.id;
    try {
      await input.loadPage();
    } catch {
      failed = true;
      stopped = "history";
      break;
    }
    pages += 1;
    if (!input.isCurrent()) {
      stopped = "closed";
      break;
    }
    const updated = input.getChat();
    if (!updated) {
      stopped = "unavailable";
      break;
    }
    if (updated.cleared) {
      stopped = "unavailable";
      break;
    }
    const query = input.getQuery();
    const matches = findChatMatches(updated.messages, query);
    const normalizedQuery = normalizeSearchText(query.trim());
    const goToFirst =
      matches.length > 0 &&
      !input.hasNavigatedToFirst(query) &&
      !visited.has(normalizedQuery);
    input.applyMatches(query, matches, goToFirst);
    if (goToFirst) visited.add(normalizedQuery);
    if (updated.historyLoadFailed) {
      failed = true;
      stopped = "history";
      break;
    }
    if (
      !shouldContinueSearchLoad({
        open: input.isCurrent(),
        sameChat: input.isCurrent(),
        hasMore: updated.hasMore === true,
        cleared: Boolean(updated.cleared),
        oldOldestId,
        newOldestId: updated.messages[0]?.id,
        loaded: pages,
        limit: maxPages,
      })
    ) {
      stopped =
        oldOldestId === updated.messages[0]?.id ? "stalled" : "complete";
      break;
    }
  }
  const finalChat = input.getChat();
  return {
    pages,
    canContinue: Boolean(
      input.isCurrent() && finalChat?.hasMore && !finalChat.cleared,
    ),
    failed,
    stopped: pages >= maxPages && stopped === "complete" ? "limit" : stopped,
  };
}

export function repeatSearchEnter(
  index: number,
  total: number,
  onNavigate: (index: number) => void,
): number {
  if (total <= 0) return index;
  const current = nextSearchIndex(index, total, 1);
  onNavigate(current);
  return current;
}

export function normalizeSearchText(value: string): string {
  return Array.from(value, (character) => {
    const lower = character.toLowerCase();
    return (lower.length === 1 ? lower : character === "İ" ? "i" : character)
      .replace(/ё/gu, "е")
      .replace(/[’‘ʼ′`]/gu, "'");
  }).join("");
}

export function findChatMatches(
  messages: readonly ChatMessage[],
  query: string,
): SearchMatch[] {
  const needle = normalizeSearchText(query.trim());
  if (Array.from(needle).length < 2) return [];
  const matches: SearchMatch[] = [];
  for (const message of [...messages].reverse()) {
    if (message.deleted || message.decryptFailed || message.call) continue;
    const text = normalizeSearchText(message.text);
    const found: SearchMatch[] = [];
    for (let from = 0; from <= text.length - needle.length;) {
      const start = text.indexOf(needle, from);
      if (start < 0) break;
      found.push({ messageId: message.id, start, end: start + needle.length });
      from = start + 1;
    }
    matches.push(...found.reverse());
  }
  return matches;
}

export function splitTextWithSearchMatches(
  parts: readonly SearchTextPart[],
  matches: readonly SearchMatch[],
): SearchSegment[] {
  const segments: SearchSegment[] = [];
  let offset = 0;
  for (const part of parts) {
    const partStart = offset;
    offset += part.value.length;
    const boundaries = new Set([partStart, offset]);
    for (const match of matches) {
      if (match.start > partStart && match.start < offset)
        boundaries.add(match.start);
      if (match.end > partStart && match.end < offset)
        boundaries.add(match.end);
    }
    const points = [...boundaries].sort((a, b) => a - b);
    for (let index = 0; index < points.length - 1; index += 1) {
      const start = points[index]!;
      const end = points[index + 1]!;
      const match = matches.find(
        (item) => item.start <= start && item.end >= end,
      );
      segments.push({
        value: part.value.slice(start - partStart, end - partStart),
        href: part.type === "link" ? part.href : undefined,
        match,
      });
    }
  }
  return segments;
}

export function nextSearchIndex(
  index: number,
  total: number,
  direction: -1 | 1,
) {
  const next = index + direction;
  return next >= 0 && next < total ? next : index;
}

export function shouldContinueSearchLoad(input: {
  open: boolean;
  sameChat: boolean;
  hasMore: boolean;
  cleared: boolean;
  oldOldestId: string | undefined;
  newOldestId: string | undefined;
  loaded: number;
  limit?: number;
}): boolean {
  return (
    input.open &&
    input.sameChat &&
    input.hasMore &&
    !input.cleared &&
    input.oldOldestId !== input.newOldestId &&
    input.loaded < (input.limit ?? 10)
  );
}
