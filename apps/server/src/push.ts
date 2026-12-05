import type { FastifyBaseLogger } from "fastify";
import type { Pool } from "pg";
import { sendNotification } from "web-push";

export type PushSendFn = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: { TTL: number; topic: string; urgency: "normal"; timeout: number },
) => Promise<unknown>;
type VapidDetails = { publicKey: string; privateKey: string; subject: string };

export function createWebPushSender(vapid: VapidDetails): PushSendFn {
  return (subscription, payload, options) =>
    sendNotification(subscription, payload, {
      ...options,
      vapidDetails: vapid,
    });
}

export type PushNotifier = {
  notifyNewMessage(
    userId: string,
    isDeviceVisible: (deviceId: string) => boolean,
  ): Promise<void>;
};
type PushRow = {
  device_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  lang: string;
};
type PushLogger = Pick<FastifyBaseLogger, "warn">;

export function createPushNotifier(deps: {
  pool: Pool;
  send: PushSendFn;
  now: () => number;
  throttleMs?: number;
  logger: PushLogger;
}): PushNotifier {
  const throttleMs = deps.throttleMs ?? 20_000;
  const lastAttempt = new Map<string, number>();
  return {
    async notifyNewMessage(userId, isDeviceVisible) {
      let rows: PushRow[];
      try {
        const result = await deps.pool.query<PushRow>(
          "SELECT s.device_id, s.endpoint, s.p256dh, s.auth, s.lang FROM push_subscriptions s JOIN devices d ON d.device_id = s.device_id WHERE s.user_id = $1 AND d.revoked_at IS NULL",
          [userId],
        );
        rows = result.rows;
      } catch {
        deps.logger.warn({ statusCode: undefined }, "Push delivery failed");
        return;
      }
      const now = deps.now();
      for (const [deviceId, attemptedAt] of lastAttempt) {
        if (now - attemptedAt >= throttleMs) lastAttempt.delete(deviceId);
      }
      const sends = rows.flatMap((row) => {
        if (isDeviceVisible(row.device_id)) return [];
        const attemptedAt = lastAttempt.get(row.device_id);
        if (attemptedAt !== undefined && now - attemptedAt < throttleMs)
          return [];
        lastAttempt.set(row.device_id, now);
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
              const statusCode =
                error &&
                typeof error === "object" &&
                "statusCode" in error &&
                typeof error.statusCode === "number"
                  ? error.statusCode
                  : undefined;
              if (statusCode === 404 || statusCode === 410) {
                try {
                  await deps.pool.query(
                    "DELETE FROM push_subscriptions WHERE device_id = $1 AND endpoint = $2",
                    [row.device_id, row.endpoint],
                  );
                } catch {
                  /* Keep delivery failures private and the notifier non-throwing. */
                }
              }
              deps.logger.warn({ statusCode }, "Push delivery failed");
            }),
        ];
      });
      await Promise.allSettled(sends);
    },
  };
}
