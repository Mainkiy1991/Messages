import type { Chat, ChatMessage } from "./chat-controller.js";
import { findChatMatches, type SearchMatch } from "./chat-search.js";

export type GlobalSearchResult = {
  peerId: string;
  message: ChatMessage;
  match: SearchMatch;
};

export function findGlobalMatches(chats: readonly Chat[], query: string) {
  const results = chats
    .filter((chat) => !chat.cleared)
    .flatMap((chat) => {
      const seen = new Set<string>();
      return findChatMatches(chat.messages, query).flatMap((match) => {
        if (seen.has(match.messageId)) return [];
        seen.add(match.messageId);
        const message = chat.messages.find(
          (item) => item.id === match.messageId,
        );
        return message ? [{ peerId: chat.peerId, message, match }] : [];
      });
    })
    .sort(
      (a, b) =>
        Date.parse(b.message.createdAt) - Date.parse(a.message.createdAt),
    );
  return results;
}

export async function runGlobalSearch(input: {
  query: string;
  getChats: () => readonly Chat[];
  loadPage: (peerId: string) => Promise<void>;
  isCurrent: () => boolean;
  onResults: (results: GlobalSearchResult[]) => void;
  maxPages?: number;
  cursor?: { value: number };
}): Promise<{ pages: number; canContinue: boolean; failed: boolean }> {
  const limit = input.maxPages ?? 10;
  let pages = 0;
  let failed = false;
  const cursor = input.cursor ?? { value: 0 };
  const seen = new Map<string, string | undefined>();
  const publish = () =>
    input.onResults(findGlobalMatches(input.getChats(), input.query));
  publish();
  while (pages < limit && input.isCurrent()) {
    const chats = input.getChats().filter((chat) => !chat.cleared);
    const available = chats.filter((chat) => chat.hasMore !== false);
    const firstPages = available.filter((chat) => !chat.historyLoaded);
    const candidates = firstPages.length ? firstPages : available;
    if (!candidates.length) break;
    const chat = candidates[cursor.value % candidates.length]!;
    cursor.value = (cursor.value + 1) % candidates.length;
    const before = chat.messages[0]?.id;
    if (seen.get(chat.peerId) === before && seen.has(chat.peerId)) {
      if (
        candidates.every(
          (item) =>
            seen.get(item.peerId) === item.messages[0]?.id &&
            seen.has(item.peerId),
        )
      )
        break;
      continue;
    }
    seen.set(chat.peerId, before);
    try {
      await input.loadPage(chat.peerId);
      pages += 1;
    } catch {
      failed = true;
      continue;
    }
    if (!input.isCurrent()) break;
    publish();
  }
  return {
    pages,
    canContinue:
      input.isCurrent() &&
      input.getChats().some((chat) => !chat.cleared && chat.hasMore !== false),
    failed,
  };
}
