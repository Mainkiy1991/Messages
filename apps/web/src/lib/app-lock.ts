import type { CallState } from "./call-machine.js";

export type LockDecision = "lock" | "defer" | "ignore";
export type LockContext = {
  screen: string;
  pinEnabled: boolean;
  callPhase: CallState["phase"];
};
export type LockMessage = { type: "lock" };
export type LockChannel = {
  postMessage(message: LockMessage): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
  removeEventListener(
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
  close(): void;
};

export function lockDecision(context: LockContext): LockDecision {
  if (context.screen !== "home" || !context.pinEnabled) return "ignore";
  return isCallBusy(context.callPhase) ? "defer" : "lock";
}

export function isCallBusy(phase: CallState["phase"]): boolean {
  return (
    phase === "outgoing" ||
    phase === "incoming" ||
    phase === "connecting" ||
    phase === "active"
  );
}

export function createAppLockChannel(
  onLock: () => void,
  Channel: typeof BroadcastChannel | null = globalThis.BroadcastChannel,
): { broadcast(): void; close(): void } {
  if (!Channel) return { broadcast() {}, close() {} };
  let channel: LockChannel;
  try {
    channel = new Channel("messages-lock");
  } catch {
    return { broadcast() {}, close() {} };
  }
  const onMessage = (event: MessageEvent<unknown>) => {
    if (
      event.data &&
      typeof event.data === "object" &&
      (event.data as { type?: unknown }).type === "lock"
    )
      onLock();
  };
  channel.addEventListener("message", onMessage);
  return {
    broadcast() {
      try {
        channel.postMessage({ type: "lock" });
      } catch {
        /* Optional cross-tab feature. */
      }
    },
    close() {
      channel.removeEventListener("message", onMessage);
      channel.close();
    },
  };
}
