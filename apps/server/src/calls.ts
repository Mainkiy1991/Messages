export type CallKind =
  "invite" | "accept" | "reject" | "cancel" | "end" | "ice";
export type CallFailureCode =
  | "invalid_time"
  | "stale_counter"
  | "self_call"
  | "rate_limited"
  | "invalid_state"
  | "already_in_call"
  | "offline"
  | "busy"
  | "unknown_call";
export type CallMessage =
  | { type: "forward" }
  | { type: "call_taken"; callId: string }
  | {
      type: "call_ended";
      callId: string;
      reason: "rejected" | "timeout" | "peer_offline";
    };
export type CallDelivery = {
  userId: string;
  endpoint?: string;
  exceptEndpoint?: string;
  message: CallMessage;
};
export type CallResult =
  | { ok: true; deliveries: CallDelivery[] }
  | { ok: false; code: CallFailureCode };
export type CallFrame = {
  kind: CallKind;
  callId: string;
  from: string;
  counter: number;
  sentAt: number;
  ciphertext: string;
};
export type RingingEndReason =
  "answered" | "rejected" | "cancelled" | "timeout" | "caller_gone";
export type CallRegistryOptions = {
  now?: () => number;
  ringingTimeoutMs?: number;
  maxActiveMs?: number;
  maxInvitesPerMinute?: number;
  timeWindowMs?: number;
  onRingingEnd?: (event: {
    callId: string;
    callee: string;
    reason: RingingEndReason;
  }) => void;
};

export const CALL_MAX_INVITES_PER_MINUTE = 30;
const MAX_PENDING_FRAMES = 64;
const MAX_PENDING_CIPHERTEXT_LENGTH = 256 * 1024;

type Call = {
  callId: string;
  caller: string;
  callee: string;
  callerEndpoint: string;
  state: "ringing" | "active";
  calleePushable: boolean;
  pendingFrames: CallFrame[];
  pendingCiphertextLength: number;
  calleeEndpoint?: string;
  createdAt: number;
  acceptedAt?: number;
  callerCounter?: number;
  calleeCounter?: number;
};

export function createCallRegistry(options: CallRegistryOptions = {}) {
  const now = options.now ?? Date.now;
  const ringingTimeoutMs = options.ringingTimeoutMs ?? 60_000;
  const maxActiveMs = options.maxActiveMs ?? 3 * 60 * 60 * 1000;
  const maxInvitesPerMinute =
    options.maxInvitesPerMinute ?? CALL_MAX_INVITES_PER_MINUTE;
  const timeWindowMs = options.timeWindowMs ?? 60_000;
  const calls = new Map<string, Call>();
  const userCalls = new Map<string, string>();
  const finished = new Map<string, number>();
  const inviteTimes = new Map<string, number[]>();

  function rememberFinished(callId: string, endedAt: number) {
    finished.delete(callId);
    finished.set(callId, endedAt);
    while (finished.size > 10_000) {
      const oldest = finished.keys().next().value;
      if (oldest === undefined) break;
      finished.delete(oldest);
    }
  }

  function endRinging(call: Call, reason: RingingEndReason) {
    try {
      options.onRingingEnd?.({
        callId: call.callId,
        callee: call.callee,
        reason,
      });
    } catch {
      // Ringing notifications must not affect call state transitions.
    }
  }

  function remove(call: Call, endedAt: number) {
    calls.delete(call.callId);
    userCalls.delete(call.caller);
    userCalls.delete(call.callee);
    call.pendingFrames.length = 0;
    call.pendingCiphertextLength = 0;
    rememberFinished(call.callId, endedAt);
  }

  function addFrame(call: Call, frame?: CallFrame) {
    if (!frame || call.pendingFrames.length >= MAX_PENDING_FRAMES) return;
    if (
      call.pendingCiphertextLength + frame.ciphertext.length >
      MAX_PENDING_CIPHERTEXT_LENGTH
    )
      return;
    call.pendingFrames.push({ ...frame });
    call.pendingCiphertextLength += frame.ciphertext.length;
  }

  function forward(
    userId: string,
    message: CallMessage = { type: "forward" },
  ): CallDelivery {
    return { userId, message };
  }

  function ended(
    userId: string,
    callId: string,
    reason: "rejected" | "timeout" | "peer_offline",
    endpoint?: string,
  ): CallDelivery {
    return {
      userId,
      ...(endpoint === undefined ? {} : { endpoint }),
      message: { type: "call_ended", callId, reason },
    };
  }

  function result(deliveries: CallDelivery[]): CallResult {
    return { ok: true, deliveries };
  }

  return {
    invite(input: {
      callId: string;
      from: string;
      to: string;
      endpoint: string;
      counter: number;
      sentAt: number;
      calleeOnline: boolean;
      calleePushable?: boolean;
      frame?: CallFrame;
    }): CallResult {
      const current = now();
      if (Math.abs(input.sentAt - current) > timeWindowMs)
        return { ok: false, code: "invalid_time" };
      if (input.from === input.to) return { ok: false, code: "self_call" };
      const times = inviteTimes.get(input.from) ?? [];
      const recent = times.filter((time) => current - time <= 60_000);
      if (recent.length >= maxInvitesPerMinute) {
        inviteTimes.set(input.from, recent);
        return { ok: false, code: "rate_limited" };
      }
      recent.push(current);
      inviteTimes.set(input.from, recent);
      if (calls.has(input.callId) || finished.has(input.callId))
        return { ok: false, code: "invalid_state" };
      if (userCalls.has(input.from))
        return { ok: false, code: "already_in_call" };
      const calleePushable = input.calleePushable === true;
      if (input.calleeOnline === false && !calleePushable)
        return { ok: false, code: "offline" };
      if (userCalls.has(input.to)) return { ok: false, code: "busy" };
      const call: Call = {
        callId: input.callId,
        caller: input.from,
        callee: input.to,
        callerEndpoint: input.endpoint,
        state: "ringing",
        calleePushable,
        pendingFrames: [],
        pendingCiphertextLength: 0,
        createdAt: current,
        callerCounter: input.counter,
      };
      addFrame(call, input.frame);
      calls.set(call.callId, call);
      userCalls.set(call.caller, call.callId);
      userCalls.set(call.callee, call.callId);
      return result([forward(input.to)]);
    },

    signal(input: {
      kind: CallKind;
      callId: string;
      from: string;
      endpoint: string;
      counter: number;
      sentAt: number;
      frame?: CallFrame;
    }): CallResult {
      if (input.kind === "invite") return { ok: false, code: "invalid_state" };
      const call = calls.get(input.callId);
      if (!call || (input.from !== call.caller && input.from !== call.callee))
        return { ok: false, code: "unknown_call" };
      const current = now();
      if (Math.abs(input.sentAt - current) > timeWindowMs)
        return { ok: false, code: "invalid_time" };
      const isCaller = input.from === call.caller;
      const previous = isCaller ? call.callerCounter : call.calleeCounter;
      if (previous !== undefined && input.counter <= previous)
        return { ok: false, code: "stale_counter" };
      let deliveries: CallDelivery[];
      switch (input.kind) {
        case "cancel":
          if (!isCaller || call.state !== "ringing")
            return { ok: false, code: "invalid_state" };
          deliveries = [forward(call.callee)];
          endRinging(call, "cancelled");
          break;
        case "reject":
          if (isCaller || call.state !== "ringing")
            return { ok: false, code: "invalid_state" };
          deliveries = [
            forward(call.caller),
            {
              userId: call.callee,
              exceptEndpoint: input.endpoint,
              message: {
                type: "call_ended",
                callId: call.callId,
                reason: "rejected",
              },
            },
          ];
          endRinging(call, "rejected");
          break;
        case "accept":
          if (isCaller || call.state !== "ringing")
            return { ok: false, code: "invalid_state" };
          call.state = "active";
          call.pendingFrames.length = 0;
          call.pendingCiphertextLength = 0;
          call.calleeEndpoint = input.endpoint;
          call.acceptedAt = current;
          deliveries = [
            forward(call.caller),
            {
              userId: call.callee,
              exceptEndpoint: input.endpoint,
              message: { type: "call_taken", callId: call.callId },
            },
          ];
          endRinging(call, "answered");
          break;
        case "ice":
          if (isCaller && call.state === "ringing") {
            deliveries = [forward(call.callee)];
            addFrame(call, input.frame);
          } else if (isCaller && call.state === "active")
            deliveries = [
              {
                userId: call.callee,
                endpoint: call.calleeEndpoint,
                message: { type: "forward" },
              },
            ];
          else if (
            !isCaller &&
            call.state === "active" &&
            input.endpoint === call.calleeEndpoint
          )
            deliveries = [forward(call.caller)];
          else return { ok: false, code: "invalid_state" };
          break;
        case "end":
          if (call.state !== "active")
            return { ok: false, code: "invalid_state" };
          if (isCaller && input.endpoint === call.callerEndpoint)
            deliveries = [
              {
                userId: call.callee,
                endpoint: call.calleeEndpoint,
                message: { type: "forward" },
              },
            ];
          else if (!isCaller && input.endpoint === call.calleeEndpoint)
            deliveries = [forward(call.caller)];
          else return { ok: false, code: "invalid_state" };
          break;
        default:
          return { ok: false, code: "invalid_state" };
      }
      if (isCaller) call.callerCounter = input.counter;
      else call.calleeCounter = input.counter;
      if (
        input.kind === "cancel" ||
        input.kind === "reject" ||
        input.kind === "end"
      )
        remove(call, current);
      return result(deliveries);
    },

    pendingFramesFor(userId: string): CallFrame[] {
      const callId = userCalls.get(userId);
      const call = callId === undefined ? undefined : calls.get(callId);
      if (!call || call.callee !== userId || call.state !== "ringing")
        return [];
      return call.pendingFrames.map((frame) => ({ ...frame }));
    },

    endpointClosed(input: {
      endpoint: string;
      userId: string;
      userHasOtherEndpoints: boolean;
    }): CallDelivery[] {
      const callId = userCalls.get(input.userId);
      const call = callId === undefined ? undefined : calls.get(callId);
      if (!call) return [];
      const isCaller = input.userId === call.caller;
      if (
        !isCaller &&
        call.state === "ringing" &&
        call.calleePushable === true &&
        input.userHasOtherEndpoints === false
      )
        return [];
      const shouldEnd =
        (isCaller && input.endpoint === call.callerEndpoint) ||
        (!isCaller &&
          call.state === "active" &&
          input.endpoint === call.calleeEndpoint) ||
        input.userHasOtherEndpoints === false;
      if (!shouldEnd) return [];
      let deliveries: CallDelivery[];
      if (isCaller) {
        if (call.state === "ringing") endRinging(call, "caller_gone");
        deliveries = [
          ended(
            call.callee,
            call.callId,
            "peer_offline",
            call.state === "active" ? call.calleeEndpoint : undefined,
          ),
        ];
      } else deliveries = [ended(call.caller, call.callId, "peer_offline")];
      remove(call, now());
      return deliveries;
    },

    sweep(): CallDelivery[] {
      const current = now();
      const deliveries: CallDelivery[] = [];
      for (const call of calls.values()) {
        const expired =
          call.state === "ringing"
            ? current - call.createdAt > ringingTimeoutMs
            : current - (call.acceptedAt ?? current) > maxActiveMs;
        if (!expired) continue;
        deliveries.push(ended(call.caller, call.callId, "timeout"));
        deliveries.push(
          ended(
            call.callee,
            call.callId,
            "timeout",
            call.state === "active" ? call.calleeEndpoint : undefined,
          ),
        );
        if (call.state === "ringing") endRinging(call, "timeout");
        remove(call, current);
      }
      for (const [callId, endedAt] of finished)
        if (current - endedAt > 2 * timeWindowMs) finished.delete(callId);
      for (const [userId, times] of inviteTimes) {
        const recent = times.filter((time) => current - time <= 60_000);
        if (recent.length === 0) inviteTimes.delete(userId);
        else inviteTimes.set(userId, recent);
      }
      return deliveries;
    },
  };
}
