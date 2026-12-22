import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { indexedDbOutbox } from "./outbox.js";

describe("encrypted IndexedDB outbox", () => {
  afterEach(async () => indexedDbOutbox.clear());

  it("persists encrypted frames per account and removes acknowledged frames", async () => {
    const frame = {
      type: "send" as const,
      clientMsgId: "msg-1",
      to: "peer",
      ciphertext: "ciphertext",
      senderCopy: "encrypted-copy",
    };
    await indexedDbOutbox.put("user-a", frame);
    expect(await indexedDbOutbox.list("user-a")).toEqual([frame]);
    expect(await indexedDbOutbox.list("user-b")).toEqual([]);
    await indexedDbOutbox.remove("user-a", "msg-1");
    expect(await indexedDbOutbox.list("user-a")).toEqual([]);
  });

  it("removes queued frames only for the cleared peer and account", async () => {
    const frame = (clientMsgId: string, to: string) => ({
      type: "send" as const,
      clientMsgId,
      to,
      ciphertext: "ciphertext",
      senderCopy: "encrypted-copy",
    });
    await indexedDbOutbox.put("user-a", frame("msg-a", "peer-a"));
    await indexedDbOutbox.put("user-a", frame("msg-b", "peer-b"));
    await indexedDbOutbox.put("user-b", frame("msg-c", "peer-a"));
    await indexedDbOutbox.removeForPeer!("user-a", "peer-a");
    expect(await indexedDbOutbox.list("user-a")).toEqual([
      frame("msg-b", "peer-b"),
    ]);
    expect(await indexedDbOutbox.list("user-b")).toEqual([
      frame("msg-c", "peer-a"),
    ]);
  });

  it("rejects an IndexedDB open that never responds after five seconds", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("indexedDB", {
      open: () => ({
        set onupgradeneeded(_: unknown) {},
        set onsuccess(_: unknown) {},
        set onerror(_: unknown) {},
        set onblocked(_: unknown) {},
      }),
    });
    const pending = indexedDbOutbox.list("user-a");
    const rejected = expect(pending).rejects.toMatchObject({
      name: "TimeoutError",
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await rejected;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("rejects a blocked IndexedDB open immediately", async () => {
    const open = vi.fn(() => {
      const request: Record<string, unknown> = {};
      Object.defineProperty(request, "error", {
        get: () => {
          throw new DOMException("pending", "InvalidStateError");
        },
      });
      queueMicrotask(() => (request.onblocked as (() => void) | undefined)?.());
      return request;
    });
    vi.stubGlobal("indexedDB", { open });
    await expect(indexedDbOutbox.list("user-a")).rejects.toMatchObject({
      name: "AbortError",
    });
    vi.unstubAllGlobals();
  });
});
