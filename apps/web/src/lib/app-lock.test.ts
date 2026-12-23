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
    let instance: FakeChannel | undefined;
    class FakeChannel {
      listener?: (event: MessageEvent<unknown>) => void;
      postMessage = vi.fn();
      addEventListener = (
        _type: "message",
        listener: (event: MessageEvent<unknown>) => void,
      ) => {
        this.listener = listener;
      };
      removeEventListener = vi.fn();
      close = vi.fn();
      constructor(_name: string) {
        instance = this;
      }
    }
    const onLock = vi.fn();
    const channel = createAppLockChannel(
      onLock,
      FakeChannel as unknown as typeof BroadcastChannel,
    );
    channel.broadcast();
    expect(instance?.postMessage).toHaveBeenCalledWith({ type: "lock" });
    instance?.listener?.({ data: { type: "lock" } } as MessageEvent<unknown>);
    expect(onLock).toHaveBeenCalledOnce();
    instance?.listener?.({
      data: { type: "secret", pin: "123" },
    } as MessageEvent<unknown>);
    expect(onLock).toHaveBeenCalledOnce();
    channel.close();
    expect(instance?.close).toHaveBeenCalledOnce();
  });
  it("works when BroadcastChannel is unavailable", () => {
    const onLock = vi.fn();
    const channel = createAppLockChannel(onLock, null);
    expect(() => channel.broadcast()).not.toThrow();
    channel.close();
    expect(onLock).not.toHaveBeenCalled();
  });
});
