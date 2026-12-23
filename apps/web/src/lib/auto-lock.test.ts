import { describe, expect, it, vi } from "vitest";
import {
  AUTO_LOCK_KEY,
  LAST_ACTIVITY_KEY,
  createAutoLock,
  readAutoLockMinutes,
} from "./auto-lock.js";

function fixture(initial: Record<string, string> = {}, busy = () => false) {
  let now = 1_000_000;
  const values = new Map(Object.entries(initial));
  const listeners = new Map<string, () => void>();
  let tick = () => {};
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  const onExpire = vi.fn();
  const lock = createAutoLock({
    now: () => now,
    storage,
    events: {
      addEventListener: (type, listener) => {
        listeners.set(type, listener);
      },
      removeEventListener: (type) => {
        listeners.delete(type);
      },
    },
    setInterval: (callback) => {
      tick = callback;
      return 1;
    },
    clearInterval: vi.fn(),
    isCallBusy: busy,
    onExpire,
  });
  return {
    lock,
    storage,
    values,
    listeners,
    onExpire,
    setNow: (value: number) => {
      now = value;
    },
    tick: () => tick(),
  };
}

describe("auto-lock", () => {
  it("defaults missing and invalid settings to five minutes", () => {
    expect(readAutoLockMinutes({ getItem: () => null, setItem() {} })).toBe(5);
    expect(
      readAutoLockMinutes({ getItem: () => "nonsense", setItem() {} }),
    ).toBe(5);
    expect(readAutoLockMinutes({ getItem: () => "4", setItem() {} })).toBe(5);
  });
  it("starts by writing time, expires once, and rejects activity after expiry", () => {
    const f = fixture({ [AUTO_LOCK_KEY]: "1" });
    f.lock.start();
    expect(f.values.get(LAST_ACTIVITY_KEY)).toBe("1000000");
    f.setNow(1_060_001);
    f.listeners.get("keydown")!();
    f.tick();
    f.listeners.get("focus")!();
    expect(f.onExpire).toHaveBeenCalledOnce();
  });
  it("refreshes before expiry and detects expiry on return after frozen time", () => {
    const f = fixture({ [AUTO_LOCK_KEY]: "1" });
    f.lock.start();
    f.setNow(1_040_000);
    f.listeners.get("input")!();
    expect(f.values.get(LAST_ACTIVITY_KEY)).toBe("1040000");
    f.setNow(1_100_001);
    f.listeners.get("visibilitychange")!();
    expect(f.onExpire).toHaveBeenCalledOnce();
  });
  it("limits local storage writes to one per second while keeping latest memory activity", () => {
    const f = fixture({ [AUTO_LOCK_KEY]: "1" });
    f.lock.start();
    f.setNow(1_000_500);
    f.listeners.get("pointerdown")!();
    expect(f.values.get(LAST_ACTIVITY_KEY)).toBe("1000000");
    f.setNow(1_001_001);
    f.listeners.get("pointerdown")!();
    expect(f.values.get(LAST_ACTIVITY_KEY)).toBe("1001001");
  });
  it("defers expiry during calls and refreshes only while within the deadline", () => {
    let busy = true;
    const f = fixture({ [AUTO_LOCK_KEY]: "1" }, () => busy);
    f.lock.start();
    f.setNow(1_030_000);
    f.tick();
    expect(f.values.get(LAST_ACTIVITY_KEY)).toBe("1030000");
    f.setNow(1_090_000);
    f.tick();
    expect(f.values.get(LAST_ACTIVITY_KEY)).toBe("1030000");
    expect(f.onExpire).not.toHaveBeenCalled();
    busy = false;
    f.tick();
    expect(f.onExpire).toHaveBeenCalledOnce();
  });
  it("handles clock rollback, disabled mode, throttled writes, and storage errors", () => {
    const rollback = fixture({
      [AUTO_LOCK_KEY]: "1",
      [LAST_ACTIVITY_KEY]: "1100001",
    });
    rollback.tick();
    expect(rollback.onExpire).toHaveBeenCalledOnce();
    const off = fixture({ [AUTO_LOCK_KEY]: "0" });
    off.lock.start();
    off.setNow(99_000_000);
    off.tick();
    expect(off.onExpire).not.toHaveBeenCalled();
    const broken = createAutoLock({
      now: () => 2_000_000,
      storage: {
        getItem() {
          throw Error();
        },
        setItem() {
          throw Error();
        },
      },
      events: { addEventListener() {}, removeEventListener() {} },
      setInterval: () => 0,
      clearInterval() {},
      isCallBusy: () => false,
      onExpire() {
        throw Error("unexpected");
      },
    });
    expect(() => broken.start()).not.toThrow();
    expect(() => broken.check()).not.toThrow();
  });
});
