import { describe, expect, it } from "vitest";
import {
  findChatMatches,
  nextSearchIndex,
  normalizeSearchText,
  splitTextWithSearchMatches,
  shouldContinueSearchLoad,
} from "./chat-search.js";
import type { ChatMessage } from "./chat-controller.js";
import { splitTextWithLinks } from "../linkify.js";

function message(
  id: string,
  text: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    text,
    direction: "in",
    createdAt: "",
    arrivalOrder: 0,
    ...extra,
  };
}

describe("chat search", () => {
  it("normalizes case, ё and apostrophes without changing positions", () => {
    expect(normalizeSearchText("ЁЖ ‘ТЕ’`СТʼ′")).toBe("еж 'те''ст''");
    expect(normalizeSearchText("İX")).toBe("ix");
    expect(findChatMatches([message("a", "Ёжик")], "еж")).toEqual([
      { messageId: "a", start: 0, end: 2 },
    ]);
    expect(findChatMatches([message("a", "Alphabet")], "pha")).toEqual([
      { messageId: "a", start: 2, end: 5 },
    ]);
  });

  it("requires two trimmed characters and excludes deleted, failed and calls", () => {
    expect(findChatMatches([message("a", "a")], " a ")).toEqual([]);
    expect(findChatMatches([message("emoji", "😀")], "😀")).toEqual([]);
    expect(
      findChatMatches(
        [
          message("deleted", "needle", { deleted: true }),
          message("failed", "needle", { decryptFailed: true }),
          message("call", "needle", { call: { kind: "audio" } as never }),
        ],
        "needle",
      ),
    ).toEqual([]);
  });

  it("orders newest message first and occurrences bottom to top", () => {
    expect(
      findChatMatches(
        [message("old", "xx xx"), message("new", "xx xx")],
        "xx",
      ).map(({ messageId, start }) => [messageId, start]),
    ).toEqual([
      ["new", 3],
      ["new", 0],
      ["old", 3],
      ["old", 0],
    ]);
  });

  it("steps within bounds and stops history at each required boundary", () => {
    expect(nextSearchIndex(0, 2, 1)).toBe(1);
    expect(nextSearchIndex(1, 2, 1)).toBe(1);
    expect(nextSearchIndex(1, 2, -1)).toBe(0);
    const base = {
      open: true,
      sameChat: true,
      hasMore: true,
      cleared: false,
      oldOldestId: "old",
      newOldestId: "new",
      loaded: 0,
    };
    expect(shouldContinueSearchLoad(base)).toBe(true);
    for (const change of [
      { open: false },
      { sameChat: false },
      { hasMore: false },
      { cleared: true },
      { oldOldestId: "same", newOldestId: "same" },
      { loaded: 10 },
    ])
      expect(shouldContinueSearchLoad({ ...base, ...change })).toBe(false);
  });

  it("finds one match spanning the linkified text boundary", () => {
    const matches = findChatMatches(
      [message("link", "gohttps://example.org")],
      "gohttps",
    );
    const segments = splitTextWithSearchMatches(
      splitTextWithLinks("gohttps://example.org"),
      matches,
    );
    expect(
      segments.filter((segment) => segment.match).map((part) => part.value),
    ).toEqual(["go", "https"]);
    expect(segments.find((segment) => segment.href)?.href).toBe(
      "https://example.org",
    );
  });
});
