import { describe, expect, it } from "vitest";
import {
  findChatMatches,
  nextSearchIndex,
  normalizeSearchText,
  runChatSearchLoad,
  repeatSearchEnter,
  shouldShowSearchContinue,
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

  it("automatic loading stops at 500 but reports older history available", async () => {
    let chat = {
      messages: Array.from({ length: 490 }, (_, index) =>
        message(`m${index}`, "no result"),
      ),
      hasMore: true,
    };
    const result = await runChatSearchLoad({
      getChat: () => chat,
      loadPage: async () => {
        chat = {
          ...chat,
          messages: [
            ...Array.from({ length: 10 }, (_, index) =>
              message(`older-${index}`, "no result"),
            ),
            ...chat.messages,
          ],
        };
      },
      isCurrent: () => true,
      getQuery: () => "needle",
      hasNavigatedToFirst: () => false,
      applyMatches: () => undefined,
      mode: "automatic",
    });
    expect(result.pages).toBe(1);
    expect(result.canContinue).toBe(true);
  });

  it("continuation loads up to ten pages even after 500 messages", async () => {
    let chat = {
      messages: Array.from({ length: 500 }, (_, index) =>
        message(`m${index}`, "no result"),
      ),
      hasMore: true,
    };
    let calls = 0;
    const result = await runChatSearchLoad({
      getChat: () => chat,
      loadPage: async () => {
        calls += 1;
        chat = {
          ...chat,
          messages: [message(`older-${calls}`, "no result"), ...chat.messages],
        };
      },
      isCurrent: () => true,
      getQuery: () => "needle",
      hasNavigatedToFirst: () => false,
      applyMatches: () => undefined,
      mode: "continue",
    });
    expect(calls).toBe(10);
    expect(result.pages).toBe(10);
    expect(result.canContinue).toBe(true);
  });

  it("shows the continue action for an empty result when older pages remain", () => {
    expect(
      shouldShowSearchContinue({
        hasMore: true,
        loading: false,
        cleared: false,
        validQuery: true,
        result: "empty",
      }),
    ).toBe(true);
    expect(
      shouldShowSearchContinue({
        hasMore: true,
        loading: false,
        cleared: false,
        validQuery: true,
        result: "pending",
      }),
    ).toBe(false);
    expect(
      shouldShowSearchContinue({
        hasMore: true,
        loading: false,
        cleared: false,
        validQuery: false,
        result: "empty",
      }),
    ).toBe(false);
  });

  it("uses the latest word after a page request is already in flight", async () => {
    let query = "first";
    let resolvePage: (() => void) | undefined;
    let chat = { messages: [message("new", "no hit")], hasMore: true };
    const applied: Array<{ query: string; goToFirst: boolean }> = [];
    const loading = runChatSearchLoad({
      getChat: () => chat,
      loadPage: () =>
        new Promise<void>((resolve) => {
          resolvePage = resolve;
        }),
      isCurrent: () => true,
      getQuery: () => query,
      hasNavigatedToFirst: () => false,
      applyMatches: (nextQuery, _matches, goToFirst) =>
        applied.push({ query: nextQuery, goToFirst }),
      mode: "automatic",
    });
    await Promise.resolve();
    query = "second";
    chat = {
      messages: [message("old", "second hit"), ...chat.messages],
      hasMore: false,
    };
    resolvePage?.();
    await loading;
    expect(applied).toEqual([{ query: "second", goToFirst: true }]);
  });

  it("moves to the first newly found match only once across pages", async () => {
    let page = 0;
    let chat = { messages: [message("new", "none")], hasMore: true };
    let navigated = false;
    const navigation: boolean[] = [];
    await runChatSearchLoad({
      getChat: () => chat,
      loadPage: async () => {
        page += 1;
        chat = {
          messages: [
            message(`old-${page}`, page === 1 ? "needle" : "needle again"),
            ...chat.messages,
          ],
          hasMore: page < 3,
        };
      },
      isCurrent: () => true,
      getQuery: () => "needle",
      hasNavigatedToFirst: () => navigated,
      applyMatches: (_query, _matches, goToFirst) => {
        navigation.push(goToFirst);
        if (goToFirst) navigated = true;
      },
      mode: "continue",
    });
    expect(navigation).toEqual([true, false, false]);
  });

  it("navigates once when another path applied matches first", async () => {
    let page = 0;
    let chat = {
      messages: [message("new", "needle already visible")],
      hasMore: true,
    };
    let navigated = false;
    const navigation: boolean[] = [];
    await runChatSearchLoad({
      getChat: () => chat,
      loadPage: async () => {
        page += 1;
        chat = {
          messages: [message(`old-${page}`, "needle older"), ...chat.messages],
          hasMore: page < 2,
        };
      },
      isCurrent: () => true,
      getQuery: () => "needle",
      hasNavigatedToFirst: () => navigated,
      applyMatches: (_query, _matches, goToFirst) => {
        navigation.push(goToFirst);
        if (goToFirst) navigated = true;
      },
      mode: "continue",
    });
    expect(navigation).toEqual([true, false]);
  });

  it("re-centers the current match on repeated Enter at the edge", () => {
    const visited: number[] = [];
    expect(repeatSearchEnter(0, 1, (index) => visited.push(index))).toBe(0);
    expect(visited).toEqual([0]);
  });

  it("stops after the active search or chat changes during a page request", async () => {
    let current = true;
    let applied = 0;
    const result = await runChatSearchLoad({
      getChat: () => ({ messages: [message("new", "none")], hasMore: true }),
      loadPage: async () => {
        current = false;
      },
      isCurrent: () => current,
      getQuery: () => "needle",
      hasNavigatedToFirst: () => false,
      applyMatches: () => {
        applied += 1;
      },
      mode: "continue",
    });
    expect(result.stopped).toBe("closed");
    expect(applied).toBe(0);
  });

  it("stops stalled history and reports a load error", async () => {
    const chat = { messages: [message("old", "none")], hasMore: true };
    const stalled = await runChatSearchLoad({
      getChat: () => chat,
      loadPage: async () => undefined,
      isCurrent: () => true,
      getQuery: () => "needle",
      hasNavigatedToFirst: () => false,
      applyMatches: () => undefined,
      mode: "continue",
    });
    expect(stalled.stopped).toBe("stalled");
    const failed = await runChatSearchLoad({
      getChat: () => chat,
      loadPage: async () => {
        throw new Error("offline");
      },
      isCurrent: () => true,
      getQuery: () => "needle",
      hasNavigatedToFirst: () => false,
      applyMatches: () => undefined,
      mode: "continue",
    });
    expect(failed.failed).toBe(true);
    expect(failed.stopped).toBe("history");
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
