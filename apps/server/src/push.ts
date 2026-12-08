import type { FastifyBaseLogger } from "fastify";
import type { Pool } from "pg";
import { sendNotification } from "web-push";

export type PushSendFn = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: {
    TTL: number;
    topic: string;
    urgency: "normal" | "high";
    timeout: number;
  },
) => Promise<unknown>;
type VapidDetails = { publicKey: string; privateKey: string; subject: string };

export function createWebPushSender(vapid: VapidDetails): PushSendFn {
  return (subscription, payload, options) =>
    sendNotification(subscription, payload, {
      ...options,
      vapidDetails: vapid,
    });
}

export type CallEndReason =
  "cancelled" | "timeout" | "caller_gone" | "answered" | "rejected";
export type CallRingingOptions = {
  batchSize?: number;
  intervalMs?: number;
  pauseMs?: number;
  maxDurationMs?: number;
  maxStarts?: number;
  windowMs?: number;
};
export type PushNotifier = {
  notifyNewMessage(
    userId: string,
    isDeviceVisible: (deviceId: string) => boolean,
  ): Promise<void>;
  canRingCall(userId: string): Promise<boolean>;
  startCallRinging(input: {
    callId: string;
    userId: string;
    isDeviceVisible: (deviceId: string) => boolean;
  }): void;
  stopCallRinging(callId: string, reason: CallEndReason): void;
  stopAll(): void;
};
type PushRow = {
  device_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  lang: string;
};
type PushLogger = Pick<FastifyBaseLogger, "warn">;
type RingingSeries = {
  stopped: boolean;
  ended: { missed: boolean } | undefined;
  callEndDevices: Set<string>;
  timers: Set<ReturnType<typeof setTimeout>>;
  sentDevices: Map<string, PushRow>;
  startedDevices: Set<string>;
  disabledDevices: Set<string>;
  startedAt: number;
  isDeviceVisible: (deviceId: string) => boolean;
};

export const CALL_RINGING_DEFAULTS = {
  batchSize: 3,
  intervalMs: 1_000,
  pauseMs: 3_000,
  maxDurationMs: 65_000,
  maxStarts: 4,
  windowMs: 60_000,
} as const;

export function createPushNotifier(deps: {
  pool: Pool;
  send: PushSendFn;
  now: () => number;
  rateLimit?: { max: number; windowMs: number };
  callRinging?: CallRingingOptions;
  logger: PushLogger;
}): PushNotifier {
  const rateLimit = deps.rateLimit ?? { max: 10, windowMs: 60_000 };
  const ringing = { ...CALL_RINGING_DEFAULTS, ...deps.callRinging };
  const attempts = new Map<string, number[]>();
  const callStarts = new Map<string, number[]>();
  const series = new Map<string, RingingSeries>();

  async function subscriptions(userId: string): Promise<PushRow[]> {
    const result = await deps.pool.query<PushRow>(
      "SELECT s.device_id, s.endpoint, s.p256dh, s.auth, s.lang FROM push_subscriptions s JOIN devices d ON d.device_id = s.device_id WHERE s.user_id = $1 AND d.revoked_at IS NULL",
      [userId],
    );
    return result.rows;
  }

  function statusOf(error: unknown): number | undefined {
    return error &&
      typeof error === "object" &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
      ? error.statusCode
      : undefined;
  }

  function logFailure(error: unknown) {
    deps.logger.warn({ statusCode: statusOf(error) }, "Push delivery failed");
  }

  async function removeSubscription(row: PushRow) {
    try {
      await deps.pool.query(
        "DELETE FROM push_subscriptions WHERE device_id = $1 AND endpoint = $2",
        [row.device_id, row.endpoint],
      );
    } catch {
      // Keep failures private and delivery non-throwing.
    }
  }

  function reserveCallStart(deviceId: string): boolean {
    const current = deps.now();
    const recent = (callStarts.get(deviceId) ?? []).filter(
      (timestamp) => current - timestamp < ringing.windowMs,
    );
    if (recent.length >= ringing.maxStarts) {
      callStarts.set(deviceId, recent);
      return false;
    }
    recent.push(current);
    callStarts.set(deviceId, recent);
    return true;
  }

  function canReserveCallStart(deviceId: string): boolean {
    const current = deps.now();
    const recent = (callStarts.get(deviceId) ?? []).filter(
      (timestamp) => current - timestamp < ringing.windowMs,
    );
    if (recent.length === 0) callStarts.delete(deviceId);
    else callStarts.set(deviceId, recent);
    return recent.length < ringing.maxStarts;
  }

  function clearSeriesTimers(active: RingingSeries) {
    for (const timer of active.timers) clearTimeout(timer);
    active.timers.clear();
  }

  function finishSeries(active: RingingSeries) {
    active.stopped = true;
    clearSeriesTimers(active);
  }

  function wait(active: RingingSeries, ms: number): Promise<boolean> {
    if (active.stopped) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        active.timers.delete(timer);
        resolve(!active.stopped);
      }, ms);
      timer.unref();
      active.timers.add(timer);
    });
  }

  async function sendCallEnd(
    active: RingingSeries,
    row: PushRow,
    missed: boolean,
  ) {
    if (active.callEndDevices.has(row.device_id)) return;
    active.callEndDevices.add(row.device_id);
    try {
      await deps.send(
        {
          endpoint: row.endpoint,
          keys: { p256dh: row.p256dh, auth: row.auth },
        },
        JSON.stringify({ v: 1, kind: "call_end", lang: row.lang, missed }),
        { TTL: 60, topic: "call", urgency: "high", timeout: 10_000 },
      );
    } catch (error) {
      const statusCode = statusOf(error);
      if (statusCode === 404 || statusCode === 410)
        await removeSubscription(row);
      else logFailure(error);
    }
  }

  async function sendCallPush(
    active: RingingSeries,
    row: PushRow,
  ): Promise<boolean> {
    if (
      active.stopped ||
      active.disabledDevices.has(row.device_id) ||
      active.isDeviceVisible(row.device_id)
    )
      return false;
    if (
      !active.startedDevices.has(row.device_id) &&
      !reserveCallStart(row.device_id)
    )
      return false;
    active.startedDevices.add(row.device_id);
    try {
      await deps.send(
        {
          endpoint: row.endpoint,
          keys: { p256dh: row.p256dh, auth: row.auth },
        },
        JSON.stringify({ v: 1, kind: "call", lang: row.lang }),
        { TTL: 60, topic: "call", urgency: "high", timeout: 10_000 },
      );
      active.sentDevices.set(row.device_id, row);
      if (active.ended) await sendCallEnd(active, row, active.ended.missed);
      return true;
    } catch (error) {
      const statusCode = statusOf(error);
      if (statusCode === 404 || statusCode === 410) {
        active.disabledDevices.add(row.device_id);
        await removeSubscription(row);
      } else logFailure(error);
      return false;
    }
  }

  async function runSeries(
    callId: string,
    userId: string,
    active: RingingSeries,
  ) {
    while (
      !active.stopped &&
      deps.now() - active.startedAt < ringing.maxDurationMs
    ) {
      let rows: PushRow[];
      try {
        rows = await subscriptions(userId);
      } catch (error) {
        logFailure(error);
        active.stopped = true;
        if (series.get(callId) === active) series.delete(callId);
        clearSeriesTimers(active);
        return;
      }
      if (active.stopped) return;
      const available = rows.filter((row) => {
        if (active.disabledDevices.has(row.device_id)) return false;
        if (active.isDeviceVisible(row.device_id)) return false;
        if (active.startedDevices.has(row.device_id)) return true;
        return canReserveCallStart(row.device_id);
      });
      if (available.length === 0) {
        const remaining =
          ringing.maxDurationMs - (deps.now() - active.startedAt);
        if (remaining <= 0) {
          finishSeries(active);
          return;
        }
        if (!(await wait(active, Math.min(ringing.pauseMs, remaining)))) return;
        continue;
      }
      for (let index = 0; index < ringing.batchSize; index++) {
        if (active.stopped) return;
        if (deps.now() - active.startedAt >= ringing.maxDurationMs) break;
        if (index > 0 && !(await wait(active, ringing.intervalMs))) return;
        const results = await Promise.all(
          available.map((row) => sendCallPush(active, row)),
        );
        if (active.stopped) return;
        if (results.every((sent) => !sent)) {
          // Visible/expired devices can leave no eligible sends for later intervals.
          if (
            available.every((row) => active.disabledDevices.has(row.device_id))
          )
            return;
        }
      }
      const remaining = ringing.maxDurationMs - (deps.now() - active.startedAt);
      if (remaining <= 0) {
        finishSeries(active);
        return;
      }
      if (!(await wait(active, Math.min(ringing.pauseMs, remaining)))) return;
    }
    finishSeries(active);
  }

  return {
    async notifyNewMessage(userId, isDeviceVisible) {
      let rows: PushRow[];
      try {
        rows = await subscriptions(userId);
      } catch {
        deps.logger.warn({ statusCode: undefined }, "Push delivery failed");
        return;
      }
      const now = deps.now();
      for (const [deviceId, timestamps] of attempts) {
        const recent = timestamps.filter(
          (timestamp) => now - timestamp < rateLimit.windowMs,
        );
        if (recent.length === 0) attempts.delete(deviceId);
        else attempts.set(deviceId, recent);
      }
      const sends = rows.flatMap((row) => {
        if (isDeviceVisible(row.device_id)) return [];
        const timestamps = attempts.get(row.device_id) ?? [];
        if (timestamps.length >= rateLimit.max) return [];
        timestamps.push(now);
        attempts.set(row.device_id, timestamps);
        const payload = JSON.stringify({
          v: 1,
          kind: "message",
          lang: row.lang,
        });
        return [
          Promise.resolve()
            .then(() =>
              deps.send(
                {
                  endpoint: row.endpoint,
                  keys: { p256dh: row.p256dh, auth: row.auth },
                },
                payload,
                { TTL: 86400, topic: "msg", urgency: "normal", timeout: 10000 },
              ),
            )
            .catch(async (error: unknown) => {
              const statusCode = statusOf(error);
              if (statusCode === 404 || statusCode === 410)
                await removeSubscription(row);
              logFailure(error);
            }),
        ];
      });
      await Promise.allSettled(sends);
    },

    async canRingCall(userId) {
      try {
        const rows = await subscriptions(userId);
        const now = deps.now();
        return rows.some((row) => {
          const recent = (callStarts.get(row.device_id) ?? []).filter(
            (timestamp) => now - timestamp < ringing.windowMs,
          );
          if (recent.length === 0) callStarts.delete(row.device_id);
          else callStarts.set(row.device_id, recent);
          return recent.length < ringing.maxStarts;
        });
      } catch {
        return false;
      }
    },

    startCallRinging(input) {
      if (series.has(input.callId)) return;
      const active: RingingSeries = {
        stopped: false,
        ended: undefined,
        callEndDevices: new Set(),
        timers: new Set(),
        sentDevices: new Map(),
        startedDevices: new Set(),
        disabledDevices: new Set(),
        startedAt: deps.now(),
        isDeviceVisible: input.isDeviceVisible,
      };
      series.set(input.callId, active);
      void runSeries(input.callId, input.userId, active).catch(
        (error: unknown) => {
          logFailure(error);
          if (series.get(input.callId) === active) series.delete(input.callId);
          active.stopped = true;
          clearSeriesTimers(active);
        },
      );
    },

    stopCallRinging(callId, reason) {
      const active = series.get(callId);
      if (!active) return;
      series.delete(callId);
      const missed =
        reason === "cancelled" ||
        reason === "timeout" ||
        reason === "caller_gone";
      active.ended = { missed };
      active.stopped = true;
      clearSeriesTimers(active);
      for (const row of active.sentDevices.values()) {
        void sendCallEnd(active, row, missed);
      }
    },

    stopAll() {
      for (const active of series.values()) {
        active.stopped = true;
        clearSeriesTimers(active);
      }
      series.clear();
    },
  };
}
