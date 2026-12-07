import { describe, expect, it, vi } from "vitest";
import { callWakeLockActive, createScreenWakeLock } from "./wake-lock.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function harness(visible = true) {
  let visibilityState = visible ? "visible" : "hidden";
  const listeners = new Set<() => void>();
  let releaseListener: (() => void) | undefined;
  const sentinel = {
    release: vi.fn(async () => undefined),
    addEventListener: vi.fn((_type: "release", listener: () => void) => {
      releaseListener = listener;
    }),
  };
  const request = vi.fn(async () => sentinel);
  const manager = createScreenWakeLock({
    wakeLock: { request },
    document: {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: vi.fn((_type, listener) => listeners.add(listener)),
      removeEventListener: vi.fn((_type, listener) =>
        listeners.delete(listener),
      ),
    },
  });
  return {
    manager,
    request,
    sentinel,
    listeners,
    makeVisible() {
      visibilityState = "visible";
      for (const listener of listeners) listener();
    },
    makeHidden() {
      visibilityState = "hidden";
      for (const listener of listeners) listener();
    },
    releaseFromBrowser() {
      releaseListener?.();
    },
  };
}

describe("screen wake lock", () => {
  it("requests a screen wake lock when activated while visible", async () => {
    const h = harness();
    h.manager.setActive(true);
    await Promise.resolve();
    expect(h.request).toHaveBeenCalledExactlyOnceWith("screen");
    expect(h.sentinel.addEventListener).toHaveBeenCalledOnce();
  });

  it("does not request twice while a lock is held or pending", async () => {
    const h = harness();
    const pending = deferred<typeof h.sentinel>();
    h.request.mockReturnValueOnce(pending.promise);
    h.manager.setActive(true);
    h.manager.setActive(true);
    expect(h.request).toHaveBeenCalledTimes(1);
    pending.resolve(h.sentinel);
    await Promise.resolve();
    expect(h.request).toHaveBeenCalledTimes(1);
    h.manager.setActive(true);
    expect(h.request).toHaveBeenCalledTimes(1);
  });

  it("releases the lock when deactivated", async () => {
    const h = harness();
    h.manager.setActive(true);
    await Promise.resolve();
    h.manager.setActive(false);
    expect(h.sentinel.release).toHaveBeenCalledOnce();
  });

  it("does not request while the page is hidden", () => {
    const h = harness(false);
    h.manager.setActive(true);
    expect(h.request).not.toHaveBeenCalled();
  });

  it("requests again when the page becomes visible during a call", async () => {
    const h = harness(false);
    h.manager.setActive(true);
    h.makeVisible();
    await Promise.resolve();
    expect(h.request).toHaveBeenCalledOnce();
  });

  it("does not request after deactivation when the page becomes visible", () => {
    const h = harness(false);
    h.manager.setActive(true);
    h.manager.setActive(false);
    h.makeVisible();
    expect(h.request).not.toHaveBeenCalled();
  });

  it("requests again after the browser releases the lock and the page returns", async () => {
    const h = harness();
    h.manager.setActive(true);
    await Promise.resolve();
    h.releaseFromBrowser();
    h.makeHidden();
    h.makeVisible();
    await Promise.resolve();
    expect(h.request).toHaveBeenCalledTimes(2);
  });

  it("ignores browsers without wake lock support", () => {
    const manager = createScreenWakeLock({
      wakeLock: undefined,
      document: undefined,
    });
    expect(() => manager.setActive(true)).not.toThrow();
    expect(() => manager.dispose()).not.toThrow();
  });

  it("ignores request failures and tries again later", async () => {
    const h = harness();
    h.request.mockRejectedValueOnce(new Error("denied"));
    expect(() => h.manager.setActive(true)).not.toThrow();
    await Promise.resolve();
    h.makeHidden();
    h.makeVisible();
    await Promise.resolve();
    expect(h.request).toHaveBeenCalledTimes(2);
  });

  it("releases a lock that arrives after deactivation", async () => {
    const h = harness();
    const pending = deferred<typeof h.sentinel>();
    h.request.mockReturnValueOnce(pending.promise);
    h.manager.setActive(true);
    h.manager.setActive(false);
    pending.resolve(h.sentinel);
    await Promise.resolve();
    expect(h.sentinel.release).toHaveBeenCalledOnce();
  });

  it("releases the lock and stops listening on dispose", async () => {
    const h = harness();
    h.manager.setActive(true);
    await Promise.resolve();
    h.manager.dispose();
    h.makeHidden();
    h.makeVisible();
    expect(h.sentinel.release).toHaveBeenCalledOnce();
    expect(h.request).toHaveBeenCalledOnce();
    expect(h.listeners.size).toBe(0);
  });

  it("releases a lock that arrives while the page is hidden", async () => {
    const h = harness();
    const pending = deferred<typeof h.sentinel>();
    h.request.mockReturnValueOnce(pending.promise);
    h.manager.setActive(true);
    h.makeHidden();
    pending.resolve(h.sentinel);
    await Promise.resolve();
    expect(h.sentinel.release).toHaveBeenCalledOnce();
    expect(h.request).toHaveBeenCalledOnce();
  });

  it("acquires again for a second call after the first one ended", async () => {
    const h = harness();
    const secondSentinel = {
      release: vi.fn(async () => undefined),
      addEventListener: vi.fn(),
    };
    h.request
      .mockResolvedValueOnce(h.sentinel)
      .mockResolvedValueOnce(secondSentinel);
    h.manager.setActive(true);
    await Promise.resolve();
    h.manager.setActive(false);
    expect(h.sentinel.release).toHaveBeenCalledOnce();
    h.manager.setActive(true);
    await Promise.resolve();
    expect(h.request).toHaveBeenCalledTimes(2);
    expect(secondSentinel.release).not.toHaveBeenCalled();
  });

  it("ignores release failures", async () => {
    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);
    try {
      const rejected = harness();
      let rejectedReleaseCalls = 0;
      Object.defineProperty(rejected.sentinel, "release", {
        value: () => {
          rejectedReleaseCalls += 1;
          return new Promise<void>((_, reject) =>
            setTimeout(() => reject(new Error("release rejected")), 0),
          );
        },
      });
      rejected.manager.setActive(true);
      await Promise.resolve();
      expect(() => rejected.manager.setActive(false)).not.toThrow();
      expect(rejectedReleaseCalls).toBe(1);

      const thrown = harness();
      let thrownReleaseCalls = 0;
      Object.defineProperty(thrown.sentinel, "release", {
        value: () => {
          thrownReleaseCalls += 1;
          throw new Error("release threw");
        },
      });
      thrown.manager.setActive(true);
      await Promise.resolve();
      expect(() => thrown.manager.dispose()).not.toThrow();
      expect(thrownReleaseCalls).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandledRejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });

  it("maps call phases to wake lock activity", () => {
    expect(callWakeLockActive("outgoing")).toBe(true);
    expect(callWakeLockActive("incoming")).toBe(true);
    expect(callWakeLockActive("connecting")).toBe(true);
    expect(callWakeLockActive("active")).toBe(true);
    expect(callWakeLockActive("idle")).toBe(false);
    expect(callWakeLockActive("ended")).toBe(false);
  });
});
