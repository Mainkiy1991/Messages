import { afterEach, describe, expect, it, vi } from "vitest";
import { FileWaiter } from "./file-waiter.js";

describe("FileWaiter", () => {
  afterEach(() => vi.useRealTimers());

  it("cancels a pending offer when its controller disappears", () => {
    vi.useFakeTimers();
    const waiter = new FileWaiter();
    const controller = {};
    const file = new File(["bytes"], "sample.bin");
    const offer = vi.fn();
    waiter.cancelForController(controller);
    waiter.start({ controller, peerId: "peer", file }, 20_000, offer);

    waiter.cancelForController(null);
    vi.advanceTimersByTime(20_000);

    expect(offer).not.toHaveBeenCalled();
    expect(waiter.isWaiting()).toBe(false);
  });
});
