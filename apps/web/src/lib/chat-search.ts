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
