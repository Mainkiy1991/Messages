import { describe, expect, it, vi } from "vitest";
import { createAppLockChannel, lockDecision } from "./app-lock.js";

describe("lockDecision", () => {
  it("ignores screens outside home and disabled PIN", () => {
    expect(
      lockDecision({ screen: "locked", pinEnabled: true, callPhase: "idle" }),
    ).toBe("ignore");
    expect(
      lockDecision({ screen: "home", pinEnabled: false, callPhase: "idle" }),
    ).toBe("ignore");
  });
  it("locks at home when idle and defers during a call", () => {
    expect(
      lockDecision({ screen: "home", pinEnabled: true, callPhase: "idle" }),
    ).toBe("lock");
    expect(
      lockDecision({ screen: "home", pinEnabled: true, callPhase: "active" }),
    ).toBe("defer");
  });
});

describe("createAppLockChannel", () => {
  it("sends and receives lock messages and closes its listener", () => {
    let listener: ((event: MessageEvent<unknown>) => void) | undefined;
    const postMessage = vi.fn();
    const removeEventListener = vi.fn();
    const close = vi.fn();
    class FakeChannel {
      postMessage = postMessage;
      addEventListener = (
        _type: "message",
        nextListener: (event: MessageEvent<unknown>) => void,
      ) => {
        listener = nextListener;
      };
      removeEventListener = removeEventListener;
      close = close;
      constructor(name: string) {
        expect(name).toBe("messages-lock");
      }
    }
    const onLock = vi.fn();
    const channel = createAppLockChannel(
      onLock,
      FakeChannel as unknown as typeof BroadcastChannel,
    );
    channel.broadcast();
    expect(postMessage).toHaveBeenCalledWith({ type: "lock" });
    listener?.({ data: { type: "lock" } } as MessageEvent<unknown>);
    expect(onLock).toHaveBeenCalledOnce();
    listener?.({
      data: { type: "secret", pin: "123" },
    } as MessageEvent<unknown>);
    expect(onLock).toHaveBeenCalledOnce();
    channel.close();
    expect(close).toHaveBeenCalledOnce();
    expect(removeEventListener).toHaveBeenCalledOnce();
  });
  it("works when BroadcastChannel is unavailable", () => {
    const onLock = vi.fn();
    const channel = createAppLockChannel(onLock, null);
    expect(() => channel.broadcast()).not.toThrow();
    channel.close();
    expect(onLock).not.toHaveBeenCalled();
  });
});
