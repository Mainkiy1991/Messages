import { describe, expect, it } from "vitest";
import type { Chat, ChatMessage } from "./chat-controller.js";
import { findGlobalMatches, runGlobalSearch } from "./global-search.js";

function message(id: string, text: string, createdAt: string): ChatMessage {
  return { id, text, createdAt, direction: "in", arrivalOrder: 0 };
}

function chat(
  peerId: string,
  messages: ChatMessage[],
  extra: Partial<Chat> = {},
): Chat {
  return { peerId, messages, unreadCount: 2, hasMore: false, ...extra };
}

describe("global search", () => {
  it("sorts newest first and skips cleared chats and duplicate message matches", () => {
    const results = findGlobalMatches(
      [
        chat("a", [message("older", "word word", "2025-01-01")]),
        chat("b", [message("newer", "word", "2025-02-01")]),
        chat("c", [message("cleared", "word", "2025-03-01")], {
          cleared: true,
        }),
      ],
      "word",
    );
    expect(results.map((item) => item.message.id)).toEqual(["newer", "older"]);
    expect(results[1]?.match.start).toBe(5);
  });

  it("loads one page at a time up to the per-run limit and ignores stale runs", async () => {
    const chats = [
      chat("a", [], { hasMore: true, historyLoaded: false }),
      chat("b", [], { hasMore: true, historyLoaded: false }),
    ];
    const loaded: string[] = [];
    let current = true;
    const result = await runGlobalSearch({
      query: "ok",
      getChats: () => chats,
      loadPage: async (peerId) => {
        loaded.push(peerId);
        const item = chats.find((candidate) => candidate.peerId === peerId)!;
        item.historyLoaded = true;
        item.messages = [
          message(
            `${peerId}-${loaded.length}`,
            "ok",
            `2025-01-${String(loaded.length).padStart(2, "0")}`,
          ),
        ];
        if (loaded.length === 11) {
          chats[0]!.hasMore = false;
          chats[1]!.hasMore = false;
        }
      },
      isCurrent: () => current,
      onResults: () => undefined,
    });
    expect(result.pages).toBe(10);
    expect(result.canContinue).toBe(true);
    expect(loaded).toHaveLength(10);
    expect(loaded.slice(0, 4)).toEqual(["a", "b", "a", "b"]);

    current = false;
    const stopped = await runGlobalSearch({
      query: "ok",
      getChats: () => chats,
      loadPage: async () => {
        throw new Error("should not load");
      },
      isCurrent: () => current,
      onResults: () => undefined,
    });
    expect(stopped.pages).toBe(0);
  });

  it("does not publish a late page after the run is cancelled", async () => {
    const chats = [chat("a", [], { hasMore: true })];
    let release!: () => void;
    let current = true;
    let updates = 0;
    const pending = runGlobalSearch({
      query: "ok",
      getChats: () => chats,
      loadPage: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      isCurrent: () => current,
      onResults: () => {
        updates += 1;
      },
    });
    await Promise.resolve();
    current = false;
    release();
    await pending;
    expect(updates).toBe(1);
  });
});
