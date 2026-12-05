import type { PushEnableResult, PushStatus } from "./push.js";

export type NotificationsKind =
  | "loading"
  | "needs_home_screen"
  | "unsupported"
  | "denied"
  | "server_off"
  | "on"
  | "off";

export function notificationsKind(
  status: PushStatus | null,
): NotificationsKind {
  if (!status) return "loading";
  if (status.support === "needs_home_screen") return "needs_home_screen";
  if (status.support === "unsupported") return "unsupported";
  if (status.subscribed) return "on";
  if (status.permission === "denied") return "denied";
  if (status.serverEnabled === false) return "server_off";
  return "off";
}

export type NotificationsMessage =
  "denied" | "dismissed" | "failed" | "unavailable";

export function enableResultMessage(
  result: PushEnableResult,
): NotificationsMessage | null {
  return result === "enabled" ? null : result;
}
