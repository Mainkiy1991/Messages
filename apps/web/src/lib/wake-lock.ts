import type { CallState } from "./call-machine.js";

export type WakeLockSentinelLike = {
  release(): Promise<void>;
  addEventListener?(type: "release", listener: () => void): void;
};

type ScreenWakeLockLike = {
  request(type: "screen"): Promise<WakeLockSentinelLike>;
};
type VisibilityDocumentLike = {
  visibilityState: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
};

export function callWakeLockActive(phase: CallState["phase"]): boolean {
  return (
    phase === "outgoing" ||
    phase === "incoming" ||
    phase === "connecting" ||
    phase === "active"
  );
}

function defaultWakeLock(): ScreenWakeLockLike | undefined {
  try {
    return typeof navigator === "undefined" ? undefined : navigator.wakeLock;
  } catch {
    return undefined;
  }
}

function defaultDocument(): VisibilityDocumentLike | undefined {
  try {
    return typeof document === "undefined" ? undefined : document;
  } catch {
    return undefined;
  }
}

function releaseSafely(sentinel: WakeLockSentinelLike): void {
  try {
    void Promise.resolve(sentinel.release()).catch(() => undefined);
  } catch {
    // Browser wake lock implementations can reject or throw while releasing.
  }
}

export function createScreenWakeLock(
  deps: {
    wakeLock?: ScreenWakeLockLike | undefined;
    document?: VisibilityDocumentLike | undefined;
  } = {},
): { setActive(active: boolean): void; dispose(): void } {
  const wakeLock = Object.hasOwn(deps, "wakeLock")
    ? deps.wakeLock
    : defaultWakeLock();
  const doc = Object.hasOwn(deps, "document")
    ? deps.document
    : defaultDocument();
  let wanted = false;
  let held: WakeLockSentinelLike | null = null;
  let pending = false;

  const acquire = async (): Promise<void> => {
    if (
      !wanted ||
      !wakeLock ||
      held ||
      pending ||
      !doc ||
      doc.visibilityState !== "visible"
    )
      return;

    pending = true;
    try {
      const sentinel = await wakeLock.request("screen");
      if (!wanted || doc.visibilityState !== "visible") {
        releaseSafely(sentinel);
      } else {
        held = sentinel;
        try {
          sentinel.addEventListener?.("release", () => {
            if (held === sentinel) held = null;
          });
        } catch {
          // The lock remains usable even if the browser rejects event wiring.
        }
      }
    } catch {
      // Wake Lock is optional and may be denied by the browser.
    } finally {
      pending = false;
    }
  };

  const onVisibilityChange = () => {
    try {
      if (doc?.visibilityState === "visible" && wanted) void acquire();
    } catch {
      // Ignore document access failures in restricted browser contexts.
    }
  };

  try {
    doc?.addEventListener("visibilitychange", onVisibilityChange);
  } catch {
    // Wake lock can still be used without visibility notifications.
  }

  return {
    setActive(active) {
      try {
        wanted = active;
        if (active) {
          void acquire();
        } else if (held) {
          const sentinel = held;
          held = null;
          releaseSafely(sentinel);
        }
      } catch {
        // This optional feature must never interfere with call state updates.
      }
    },
    dispose() {
      try {
        wanted = false;
        if (held) {
          const sentinel = held;
          held = null;
          releaseSafely(sentinel);
        }
        try {
          doc?.removeEventListener("visibilitychange", onVisibilityChange);
        } catch {
          // Ignore document cleanup failures.
        }
      } catch {
        // Cleanup must not interrupt component unmounting.
      }
    },
  };
}
