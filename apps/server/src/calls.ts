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
export type CallRegistryOptions = {
  now?: () => number;
  ringingTimeoutMs?: number;
  maxActiveMs?: number;
  maxInvitesPerMinute?: number;
  timeWindowMs?: number;
};

export const CALL_MAX_INVITES_PER_MINUTE = 30;

type Call = {
  callId: string;
  caller: string;
  callee: string;
  callerEndpoint: string;
  state: "ringing" | "active";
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

  function remove(call: Call, endedAt: number) {
    calls.delete(call.callId);
    userCalls.delete(call.caller);
    userCalls.delete(call.callee);
    rememberFinished(call.callId, endedAt);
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
      if (input.calleeOnline === false) return { ok: false, code: "offline" };
      if (userCalls.has(input.to)) return { ok: false, code: "busy" };
      const call: Call = {
        callId: input.callId,
        caller: input.from,
        callee: input.to,
        callerEndpoint: input.endpoint,
        state: "ringing",
        createdAt: current,
        callerCounter: input.counter,
      };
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
          break;
        case "accept":
          if (isCaller || call.state !== "ringing")
            return { ok: false, code: "invalid_state" };
          call.state = "active";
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
          break;
        case "ice":
          if (isCaller && call.state === "ringing")
            deliveries = [forward(call.callee)];
          else if (isCaller && call.state === "active")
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

    endpointClosed(input: {
      endpoint: string;
      userId: string;
      userHasOtherEndpoints: boolean;
    }): CallDelivery[] {
      const callId = userCalls.get(input.userId);
      const call = callId === undefined ? undefined : calls.get(callId);
      if (!call) return [];
      const isCaller = input.userId === call.caller;
      const shouldEnd =
        (isCaller && input.endpoint === call.callerEndpoint) ||
        (!isCaller &&
          call.state === "active" &&
          input.endpoint === call.calleeEndpoint) ||
        input.userHasOtherEndpoints === false;
      if (!shouldEnd) return [];
      let deliveries: CallDelivery[];
      if (isCaller)
        deliveries = [
          ended(
            call.callee,
            call.callId,
            "peer_offline",
            call.state === "active" ? call.calleeEndpoint : undefined,
          ),
        ];
      else deliveries = [ended(call.caller, call.callId, "peer_offline")];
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
