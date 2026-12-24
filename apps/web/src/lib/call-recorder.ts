import type { CallRecord } from "@messages/crypto";
import type { CallState } from "./call-machine.js";

type OutgoingCall = {
  callId: string;
  peerId: string;
  kind: CallRecord["kind"];
  accepted: boolean;
  activeAt?: number;
};

export class CallRecorder {
  private call: OutgoingCall | null = null;

  transition(
    state: CallState,
    now = Date.now(),
  ): { peerId: string; call: CallRecord } | undefined {
    if (state.phase === "outgoing") {
      this.call = {
        callId: state.callId,
        peerId: state.peerId,
        kind: state.kind ?? "audio",
        accepted: false,
      };
      return;
    }
    const call = this.call;
    if (!call) return;
    if (state.phase !== "idle" && state.callId !== call.callId) return;
    if (state.phase === "connecting") call.accepted = true;
    if (state.phase === "active") {
      call.accepted = true;
      call.activeAt ??= now;
    }
    if (state.phase !== "ended" && state.phase !== "idle") return;
    this.call = null;
    const reason = state.phase === "ended" ? state.reason : undefined;
    if (call.activeAt !== undefined)
      return {
        peerId: call.peerId,
        call: {
          kind: call.kind,
          outcome: "done",
          durationSec: Math.min(
            86400,
            Math.max(0, Math.floor((now - call.activeAt) / 1000)),
          ),
        },
      };
    if (call.accepted)
      return {
        peerId: call.peerId,
        call: { kind: call.kind, outcome: "failed" },
      };
    if (
      ["not_allowed", "rate_limited", "clock", "gone", "failed"].includes(
        reason ?? "",
      )
    )
      return;
    if (reason === "rejected")
      return {
        peerId: call.peerId,
        call: { kind: call.kind, outcome: "declined" },
      };
    return {
      peerId: call.peerId,
      call: { kind: call.kind, outcome: "missed" },
    };
  }
}
