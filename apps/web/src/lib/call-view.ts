import type { CallEndReason, CallState } from "./call-machine.js";
import type { CallMedia } from "./call-media.js";
import type { CallRecord } from "@messages/crypto";
import { getLanguageLocale, strings, type Language } from "../i18n.js";

type CallMediaActions = Pick<CallMedia, "acceptCall" | "setCameraEnabled">;

export type CallPanelViewName =
  "incoming" | "outgoing" | "connecting" | "active" | "ended" | "notice";

export const CALL_END_REASONS = [
  "completed",
  "cancelled",
  "rejected",
  "rejected_elsewhere",
  "taken_elsewhere",
  "missed",
  "no_answer",
  "connect_timeout",
  "peer_offline",
  "connection_lost",
  "offline",
  "busy",
  "not_allowed",
  "rate_limited",
  "clock",
  "gone",
  "failed",
] as const satisfies readonly CallEndReason[];

const COMPLETE_END_REASONS: Record<CallEndReason, true> = {
  completed: true,
  cancelled: true,
  rejected: true,
  rejected_elsewhere: true,
  taken_elsewhere: true,
  missed: true,
  no_answer: true,
  connect_timeout: true,
  peer_offline: true,
  connection_lost: true,
  offline: true,
  busy: true,
  not_allowed: true,
  rate_limited: true,
  clock: true,
  gone: true,
  failed: true,
};
void COMPLETE_END_REASONS;

export function formatCallDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const seconds = Math.floor(ms / 1000);
  const totalMinutes = Math.floor(seconds / 60);
  const secs = String(seconds % 60).padStart(2, "0");
  if (totalMinutes >= 60) {
    return `${Math.floor(totalMinutes / 60)}:${String(totalMinutes % 60).padStart(2, "0")}:${secs}`;
  }
  return `${totalMinutes}:${secs}`;
}

export function endReasonKey(
  reason: CallEndReason,
): `callEnd_${CallEndReason}` {
  return `callEnd_${reason}`;
}

export function errorKey(error: string): string | null {
  switch (error) {
    case "mic_denied":
      return "callErr_micDenied";
    case "mic_unavailable":
      return "callErr_micUnavailable";
    case "camera_denied":
      return "callErr_cameraDenied";
    case "camera_unavailable":
      return "callErr_cameraUnavailable";
    case "unsupported":
      return "callErr_unsupported";
    case "not_connected":
      return "callEnd_connection_lost";
    case "bad_peer_key":
    case "too_large":
    case "negotiation_failed":
    case "bad_signal":
    case "ice_failed":
      return "callEnd_failed";
    case "already_in_call":
    case "wrong_state":
    case "aborted":
      return null;
    default:
      return "callEnd_failed";
  }
}

export function acceptIncomingCall(
  callMedia: CallMediaActions,
  choice: "video" | "audio",
) {
  return callMedia.acceptCall({ video: choice === "video" });
}

export function createPendingCallAccept(
  onPendingChange: (pending: boolean) => void,
) {
  let pending = false;
  return {
    async run<T>(action: () => Promise<T>): Promise<T | undefined> {
      if (pending) return undefined;
      pending = true;
      onPendingChange(true);
      try {
        return await action();
      } finally {
        pending = false;
        onPendingChange(false);
      }
    },
  };
}

export function toggleCamera(
  callMedia: CallMediaActions,
  currentlyEnabled: boolean,
) {
  return callMedia.setCameraEnabled(!currentlyEnabled);
}

export function canStartCall(input: {
  isSavedChat: boolean;
  connectionState: string;
  phase: CallState["phase"];
}): boolean {
  return (
    !input.isSavedChat &&
    input.connectionState === "connected" &&
    (input.phase === "idle" || input.phase === "ended")
  );
}

export function callAvatarInitial(label: string): string {
  const first = Array.from(label.trim())[0];
  return first ? first.toLocaleUpperCase() : "?";
}

export function canMinimizeCall(phase: CallState["phase"]): boolean {
  return phase === "outgoing" || phase === "connecting" || phase === "active";
}

export function callPanelMode(
  phase: CallState["phase"],
  minimized: boolean,
): "window" | "strip" {
  return minimized && canMinimizeCall(phase) ? "strip" : "window";
}

export function showsIpHint(view: CallPanelViewName): boolean {
  return view === "incoming" || view === "outgoing" || view === "connecting";
}

export function callTabTitle(input: {
  state: CallState;
  label: string;
  baseTitle: string;
  incomingText: (label: string) => string;
}): string {
  return input.state.phase === "incoming"
    ? `📞 ${input.incomingText(input.label)}`
    : input.baseTitle;
}

export type CallRecordDirection = "in" | "out";

export type CallRecordTitleKey =
  | "callRecordDoneOut"
  | "callRecordDoneIn"
  | "callRecordMissedIn"
  | "callRecordMissedOut"
  | "callRecordDeclined"
  | "callRecordFailed";

/** Only a live call row is drawn as a record; deleted and broken ones are not. */
export function isCallRecord(message: {
  call?: CallRecord;
  deleted?: boolean;
  decryptFailed?: boolean;
}): boolean {
  return Boolean(message.call) && !message.deleted && !message.decryptFailed;
}

export function callRecordTitleKey(
  record: CallRecord,
  direction: CallRecordDirection,
): CallRecordTitleKey {
  switch (record.outcome) {
    case "done":
      return direction === "out" ? "callRecordDoneOut" : "callRecordDoneIn";
    case "missed":
      return direction === "in" ? "callRecordMissedIn" : "callRecordMissedOut";
    case "declined":
      return "callRecordDeclined";
    case "failed":
      return "callRecordFailed";
  }
}

export function callRecordTitle(
  record: CallRecord,
  direction: CallRecordDirection,
  language: Language,
): string {
  return strings[language][callRecordTitleKey(record, direction)];
}

export function callRecordArrow(direction: CallRecordDirection): "↗" | "↙" {
  return direction === "out" ? "↗" : "↙";
}

/** Whole seconds to the shared `m:ss` / `h:mm:ss` format; only done calls have it. */
export function callRecordDuration(record: CallRecord): string | null {
  if (record.outcome !== "done" || record.durationSec === undefined)
    return null;
  return formatCallDuration(record.durationSec * 1000);
}

export function callRecordTimeText(
  createdAt: string,
  language: Language,
): string {
  return new Date(createdAt).toLocaleTimeString(getLanguageLocale(language), {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function callRecordMetaParts(
  record: CallRecord,
  direction: CallRecordDirection,
  createdAt: string,
  language: Language,
): { arrow: "↗" | "↙"; text: string } {
  const time = callRecordTimeText(createdAt, language);
  const duration = callRecordDuration(record);
  return {
    arrow: callRecordArrow(direction),
    text: duration === null ? time : `${time}, ${duration}`,
  };
}

/** Only an incoming missed call is highlighted red; every other arrow is green. */
export function callRecordIsMissed(
  record: CallRecord,
  direction: CallRecordDirection,
): boolean {
  return record.outcome === "missed" && direction === "in";
}

export type CallRecordClickAction = "call" | "toggle" | "suppress" | "ignore";

export function callRecordClickAction(input: {
  selectionMode: boolean;
  suppressedClick: boolean;
  menuClosing: boolean;
  canStartCall: boolean;
  interactiveChild: boolean;
}): CallRecordClickAction {
  if (input.suppressedClick) return "suppress";
  if (input.selectionMode) return "toggle";
  if (input.menuClosing) return "ignore";
  if (input.interactiveChild) return "ignore";
  if (!input.canStartCall) return "ignore";
  return "call";
}

/** Quiet delivery statuses are never shown on a record; only a send error stays. */
export function callRecordStatusText(
  status: "sending" | "sent" | "delivered" | "read" | "error" | undefined,
  failedLabel: string,
): string {
  return status === "error" ? failedLabel : "";
}
