export const AUTO_LOCK_KEY = "messages.autoLockMinutes";
export const LAST_ACTIVITY_KEY = "messages.lastActivityAt";
export const AUTO_LOCK_MINUTES = [
  0, 1, 2, 3, 5, 10, 30, 60, 120, 180, 300, 600,
] as const;
const ACTIVITY_EVENTS = [
  "pointerdown",
  "keydown",
  "input",
  "wheel",
  "touchstart",
  "touchmove",
] as const;

export interface AutoLockStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export interface AutoLockEvents {
  addEventListener(
    type: string,
    listener: () => void,
    options?: AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: () => void,
    options?: EventListenerOptions | boolean,
  ): void;
}
export interface AutoLockOptions {
  now: () => number;
  storage: AutoLockStorage;
  events: AutoLockEvents;
  setInterval: (callback: () => void, milliseconds: number) => unknown;
  clearInterval: (handle: unknown) => void;
  isCallBusy: () => boolean;
  onExpire: () => void;
}

export function readAutoLockMinutes(storage: AutoLockStorage): number {
  try {
    const stored = storage.getItem(AUTO_LOCK_KEY);
    if (stored === null || stored.trim() === "") return 5;
    const value = Number(stored);
    return AUTO_LOCK_MINUTES.includes(
      value as (typeof AUTO_LOCK_MINUTES)[number],
    )
      ? value
      : 5;
  } catch {
    return 5;
  }
}

export function createAutoLock(options: AutoLockOptions) {
  let memoryLast: number | null = null;
  let lastWrite = -Infinity;
  let expired = false;
  let stopped = false;
  const readLast = () => {
    try {
      const stored = Number(options.storage.getItem(LAST_ACTIVITY_KEY));
      if (Number.isFinite(stored) && stored > 0) return stored;
    } catch {
      /* Fall back to this tab's memory. */
    }
    return memoryLast ?? options.now();
  };
  const write = (time: number, force = false) => {
    memoryLast = time;
    if (!force && time - lastWrite < 1000) return;
    lastWrite = time;
    try {
      options.storage.setItem(LAST_ACTIVITY_KEY, String(time));
    } catch {
      /* Memory remains available. */
    }
  };
  const check = (recordActivity: boolean) => {
    if (stopped || expired) return;
    const now = options.now();
    const minutes = readAutoLockMinutes(options.storage);
    const last = readLast();
    if (
      minutes !== 0 &&
      (now - last >= minutes * 60_000 || last > now + 60_000)
    ) {
      if (options.isCallBusy()) return;
      expired = true;
      options.onExpire();
      return;
    }
    if (minutes === 0) {
      if (recordActivity) write(now);
      return;
    }
    if (options.isCallBusy()) write(now);
    else if (recordActivity) write(now);
  };
  const activity = () => check(true);
  const signal = () => check(false);
  const interval = options.setInterval(signal, 5000);
  for (const type of ACTIVITY_EVENTS)
    options.events.addEventListener(type, activity, {
      capture: true,
      passive: true,
    });
  for (const type of ["visibilitychange", "pageshow", "focus"])
    options.events.addEventListener(type, signal);
  return {
    start() {
      write(options.now(), true);
    },
    stop() {
      stopped = true;
      options.clearInterval(interval);
      for (const type of ACTIVITY_EVENTS)
        options.events.removeEventListener(type, activity, { capture: true });
      for (const type of ["visibilitychange", "pageshow", "focus"])
        options.events.removeEventListener(type, signal);
    },
    check: signal,
  };
}
