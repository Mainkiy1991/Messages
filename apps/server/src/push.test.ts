import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { createPushNotifier, type PushSendFn } from "./push.js";

type TestRow = {
  device_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  lang: string;
};
const rows: TestRow[] = [];
const notifiers: Array<ReturnType<typeof createPushNotifier>> = [];
const logger = { warn: vi.fn() };

function makeNotifier(
  send: PushSendFn,
  options: {
    now?: () => number;
    callRinging?: {
      batchSize?: number;
      intervalMs?: number;
      pauseMs?: number;
      maxDurationMs?: number;
      maxStarts?: number;
      windowMs?: number;
    };
    rateLimit?: { max: number; windowMs: number };
    useCallRingingDefaults?: boolean;
  } = {},
) {
  const pool = {
    query: vi.fn(async (sql: string) => {
      if (sql.startsWith("DELETE")) return { rows: [], rowCount: 1 };
      return { rows: [...rows] };
    }),
  } as unknown as Pool;
  const notifier = createPushNotifier({
    pool,
    send,
    now: options.now ?? Date.now,
    logger,
    callRinging: options.useCallRingingDefaults
      ? options.callRinging
      : {
          intervalMs: 5,
          pauseMs: 20,
          maxDurationMs: 2_000,
          ...options.callRinging,
        },
    rateLimit: options.rateLimit,
  });
  notifiers.push(notifier);
  return { notifier, pool };
}

function row(device_id: string): TestRow {
  return {
    device_id,
    endpoint: `https://push.example/${device_id}`,
    p256dh: "public-key",
    auth: "auth-key",
    lang: "ru",
  };
}

afterEach(() => {
  for (const notifier of notifiers.splice(0)) notifier.stopAll();
  rows.length = 0;
  logger.warn.mockClear();
});

describe("call push notifier", () => {
  it("sends three-call batches with a pause and the call payload", async () => {
    rows.push(row("hidden"));
    const sentAt: number[] = [];
    const send = vi.fn<PushSendFn>(async (_sub, payload, options) => {
      sentAt.push(Date.now());
      expect(options).toEqual({
        TTL: 60,
        topic: "call",
        urgency: "high",
        timeout: 10_000,
      });
      expect(JSON.parse(payload)).toEqual({ v: 1, kind: "call", lang: "ru" });
    });
    const { notifier } = makeNotifier(send, {
      callRinging: { batchSize: 3, intervalMs: 6 },
    });
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      notifier.startCallRinging({
        callId: "rhythm",
        userId: "callee",
        isDeviceVisible: () => false,
      });
      for (let index = 0; index < 10; index++) await Promise.resolve();
      expect(send).toHaveBeenCalledTimes(1);
      expect(sentAt).toEqual([0]);
      await vi.advanceTimersByTimeAsync(6);
      expect(send).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(6);
      expect(send).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(19);
      expect(send).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(send).toHaveBeenCalledTimes(4);
      expect(sentAt).toEqual([0, 6, 12, 32]);
      await vi.advanceTimersByTimeAsync(6);
      await vi.advanceTimersByTimeAsync(6);
      expect(send).toHaveBeenCalledTimes(6);
      expect(sentAt).toEqual([0, 6, 12, 32, 38, 44]);
    } finally {
      notifier.stopAll();
      vi.useRealTimers();
    }
  });

  it("uses default ringing settings to send one push every four seconds", async () => {
    rows.push(row("hidden"));
    const sentAt: number[] = [];
    const send = vi.fn<PushSendFn>(async (_subscription, payload) => {
      if (JSON.parse(payload).kind === "call") sentAt.push(Date.now());
    });
    const { notifier } = makeNotifier(send, { useCallRingingDefaults: true });
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      notifier.startCallRinging({
        callId: "default-rhythm",
        userId: "callee",
        isDeviceVisible: () => false,
      });
      for (let index = 0; index < 10; index++) await Promise.resolve();
      expect(sentAt).toEqual([0]);

      await vi.advanceTimersByTimeAsync(3_999);
      expect(sentAt).toEqual([0]);
      await vi.advanceTimersByTimeAsync(1);
      expect(sentAt).toEqual([0, 4_000]);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(sentAt).toEqual([0, 4_000, 8_000]);

      notifier.stopCallRinging("default-rhythm", "cancelled");
      await vi.advanceTimersByTimeAsync(20_000);
      expect(sentAt).toEqual([0, 4_000, 8_000]);
    } finally {
      notifier.stopAll();
      vi.useRealTimers();
    }
  });

  it("skips visible devices and checks visibility before every push", async () => {
    rows.push(row("becomes-visible"), row("visible"));
    let pushesForHidden = 0;
    const send = vi.fn<PushSendFn>(async (subscription) => {
      if (subscription.endpoint.endsWith("becomes-visible")) pushesForHidden++;
    });
    const { notifier } = makeNotifier(send, {
      callRinging: { intervalMs: 5, pauseMs: 100 },
    });
    notifier.startCallRinging({
      callId: "visibility",
      userId: "callee",
      isDeviceVisible: (deviceId) =>
        deviceId === "visible" ||
        (deviceId === "becomes-visible" && pushesForHidden >= 2),
    });
    await vi.waitFor(() => expect(pushesForHidden).toBe(2), { timeout: 1_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pushesForHidden).toBe(2);
    expect(
      send.mock.calls.every(
        ([subscription]) =>
          subscription.endpoint !== "https://push.example/visible",
      ),
    ).toBe(true);
  });

  it.each([
    ["cancelled", true],
    ["timeout", true],
    ["caller_gone", true],
    ["answered", false],
    ["rejected", false],
  ] as const)("stops a series once with missed=%s", async (reason, missed) => {
    rows.push(row("sent"), row("never-sent"));
    const send = vi.fn<PushSendFn>(async (subscription, payload) => {
      if (subscription.endpoint.endsWith("never-sent"))
        throw new Error("not expected");
      if (JSON.parse(payload).kind === "call_end") return;
    });
    const { notifier } = makeNotifier(send, {
      callRinging: { intervalMs: 10, pauseMs: 100 },
    });
    notifier.startCallRinging({
      callId: `stop-${reason}`,
      userId: "callee",
      isDeviceVisible: (deviceId) => deviceId === "never-sent",
    });
    await vi.waitFor(
      () =>
        expect(
          send.mock.calls.some(
            ([, payload]) => JSON.parse(payload).kind === "call",
          ),
        ).toBe(true),
      { timeout: 1_000 },
    );
    notifier.stopCallRinging(`stop-${reason}`, reason);
    notifier.stopCallRinging(`stop-${reason}`, reason);
    await vi.waitFor(
      () =>
        expect(
          send.mock.calls.some(
            ([, payload]) => JSON.parse(payload).kind === "call_end",
          ),
        ).toBe(true),
      { timeout: 1_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const ends = send.mock.calls.filter(
      ([, payload]) => JSON.parse(payload).kind === "call_end",
    );
    expect(ends).toHaveLength(1);
    expect(JSON.parse(ends[0]![1])).toEqual({
      v: 1,
      kind: "call_end",
      lang: "ru",
      missed,
    });
    expect(
      send.mock.calls.find(
        ([, payload]) => JSON.parse(payload).kind === "call_end",
      )?.[2],
    ).toEqual({
      TTL: 60,
      topic: "call",
      urgency: "high",
      timeout: 10_000,
    });
    const callsAfterStop = send.mock.calls.filter(
      ([, payload]) => JSON.parse(payload).kind === "call",
    ).length;
    expect(callsAfterStop).toBeGreaterThanOrEqual(1);
  });

  it.each([
    ["cancelled", true],
    ["answered", false],
  ] as const)(
    "sends call_end after an in-flight call push resolves (%s)",
    async (reason, missed) => {
      rows.push(row("pending"));
      let resolvePush!: () => void;
      const pendingPush = new Promise<void>((resolve) => {
        resolvePush = resolve;
      });
      const send = vi.fn<PushSendFn>(async (_subscription, payload) => {
        if (JSON.parse(payload).kind === "call") await pendingPush;
      });
      const { notifier } = makeNotifier(send);
      notifier.startCallRinging({
        callId: `race-${reason}`,
        userId: "callee",
        isDeviceVisible: () => false,
      });
      await vi.waitFor(() =>
        expect(
          send.mock.calls.some(
            ([, payload]) => JSON.parse(payload).kind === "call",
          ),
        ).toBe(true),
      );
      notifier.stopCallRinging(`race-${reason}`, reason);
      resolvePush();
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(
        send.mock.calls.map(([, payload]) => JSON.parse(payload).kind),
      ).toEqual(["call", "call_end"]);
      expect(JSON.parse(send.mock.calls[1]![1]).missed).toBe(missed);
      notifier.stopAll();
    },
  );

  it("sends only one call_end when a second call push resolves after stop", async () => {
    rows.push(row("deduplicated"));
    let resolveSecondPush!: () => void;
    const secondPush = new Promise<void>((resolve) => {
      resolveSecondPush = resolve;
    });
    let callPushCount = 0;
    const send = vi.fn<PushSendFn>(async (_subscription, payload) => {
      if (JSON.parse(payload).kind !== "call") return;
      callPushCount++;
      if (callPushCount === 2) await secondPush;
    });
    const { notifier } = makeNotifier(send, {
      callRinging: { batchSize: 1, intervalMs: 5, pauseMs: 100 },
    });
    notifier.startCallRinging({
      callId: "deduplicated-end",
      userId: "callee",
      isDeviceVisible: () => false,
    });
    await vi.waitFor(() => expect(callPushCount).toBe(2), { timeout: 1_000 });

    notifier.stopCallRinging("deduplicated-end", "cancelled");
    resolveSecondPush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await vi.waitFor(() =>
      expect(
        send.mock.calls.filter(
          ([, payload]) => JSON.parse(payload).kind === "call_end",
        ),
      ).toHaveLength(1),
    );
    expect(
      send.mock.calls.map(([, payload]) => JSON.parse(payload).kind),
    ).toEqual(["call", "call", "call_end"]);
    notifier.stopAll();
  });

  it("does not send call_end when an in-flight call push fails", async () => {
    rows.push(row("failed-pending"));
    let rejectPush!: (error: Error) => void;
    const pendingPush = new Promise<void>((_resolve, reject) => {
      rejectPush = reject;
    });
    const send = vi.fn<PushSendFn>(async (_subscription, payload) => {
      if (JSON.parse(payload).kind === "call") await pendingPush;
    });
    const { notifier } = makeNotifier(send);
    notifier.startCallRinging({
      callId: "failed-race",
      userId: "callee",
      isDeviceVisible: () => false,
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    notifier.stopCallRinging("failed-race", "cancelled");
    rejectPush(new Error("delivery failed"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      send.mock.calls.map(([, payload]) => JSON.parse(payload).kind),
    ).toEqual(["call"]);
    notifier.stopAll();
  });

  it.each([404, 410])(
    "removes a subscription when call_end returns %i",
    async (statusCode) => {
      rows.push(row("expired-end"));
      const send = vi.fn<PushSendFn>(async (_subscription, payload) => {
        if (JSON.parse(payload).kind === "call_end")
          throw Object.assign(new Error("gone"), { statusCode });
      });
      const { notifier, pool } = makeNotifier(send);
      notifier.startCallRinging({
        callId: `expired-end-${statusCode}`,
        userId: "callee",
        isDeviceVisible: () => false,
      });
      await vi.waitFor(() =>
        expect(
          send.mock.calls.some(
            ([, payload]) => JSON.parse(payload).kind === "call",
          ),
        ).toBe(true),
      );
      notifier.stopCallRinging(`expired-end-${statusCode}`, "cancelled");
      await vi.waitFor(() =>
        expect(pool.query).toHaveBeenCalledWith(
          "DELETE FROM push_subscriptions WHERE device_id = $1 AND endpoint = $2",
          ["expired-end", "https://push.example/expired-end"],
        ),
      );
      notifier.stopAll();
    },
  );

  it("limits four series starts independently from the message push limit", async () => {
    rows.push(row("device"));
    const send = vi.fn<PushSendFn>(async () => {});
    let now = 10_000;
    const { notifier } = makeNotifier(send, {
      now: () => now,
      rateLimit: { max: 0, windowMs: 60_000 },
      callRinging: { intervalMs: 2, pauseMs: 2, maxDurationMs: 250 },
    });
    for (let index = 0; index < 4; index++) {
      expect(await notifier.canRingCall("callee")).toBe(true);
      const previousCount = send.mock.calls.length;
      notifier.startCallRinging({
        callId: `limited-${index}`,
        userId: "callee",
        isDeviceVisible: () => false,
      });
      await vi.waitFor(
        () => expect(send.mock.calls.length).toBeGreaterThan(previousCount),
        { timeout: 1_000 },
      );
      notifier.stopAll();
      now += 1;
    }
    expect(await notifier.canRingCall("callee")).toBe(false);
    now += 60_001;
    expect(await notifier.canRingCall("callee")).toBe(true);
  });

  it("stops call pushes at the duration ceiling but retains state for one call_end", async () => {
    rows.push(row("device"));
    let now = 0;
    const send = vi.fn<PushSendFn>(async (_subscription, payload) => {
      if (JSON.parse(payload).kind === "call") now += 5;
    });
    const { notifier } = makeNotifier(send, {
      now: () => now,
      callRinging: {
        intervalMs: 5,
        pauseMs: 5,
        maxDurationMs: 20,
      },
    });
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      notifier.startCallRinging({
        callId: "duration-cap",
        userId: "callee",
        isDeviceVisible: () => false,
      });
      for (let index = 0; index < 10; index++) await Promise.resolve();
      await vi.advanceTimersByTimeAsync(100);
      const callPushes = send.mock.calls.filter(
        ([, payload]) => JSON.parse(payload).kind === "call",
      );
      expect(callPushes.length).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(100);
      expect(
        send.mock.calls.filter(
          ([, payload]) => JSON.parse(payload).kind === "call",
        ),
      ).toHaveLength(callPushes.length);
      notifier.stopCallRinging("duration-cap", "timeout");
      for (let index = 0; index < 10; index++) await Promise.resolve();
      expect(vi.getTimerCount()).toBe(0);
      expect(
        send.mock.calls.filter(
          ([, payload]) => JSON.parse(payload).kind === "call_end",
        ),
      ).toHaveLength(1);
      expect(
        send.mock.calls.filter(
          ([, payload]) => JSON.parse(payload).kind === "call",
        ),
      ).toHaveLength(callPushes.length);
    } finally {
      notifier.stopAll();
      vi.useRealTimers();
    }
  });

  it.each([404, 410])(
    "removes an expired subscription and stops sending to it (%i)",
    async (statusCode) => {
      rows.push(row("expired"));
      const send = vi.fn<PushSendFn>(async () => {
        throw Object.assign(new Error("gone"), { statusCode });
      });
      const { notifier, pool } = makeNotifier(send, {
        callRinging: { intervalMs: 2, pauseMs: 2 },
      });
      notifier.startCallRinging({
        callId: `expired-${statusCode}`,
        userId: "callee",
        isDeviceVisible: () => false,
      });
      await vi.waitFor(
        () =>
          expect(pool.query).toHaveBeenCalledWith(
            "DELETE FROM push_subscriptions WHERE device_id = $1 AND endpoint = $2",
            ["expired", "https://push.example/expired"],
          ),
        { timeout: 1_000 },
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("logs only status codes for other failures and does not throw", async () => {
    rows.push(row("failed"));
    const send = vi.fn<PushSendFn>(async () => {
      throw Object.assign(new Error("private error"), {
        statusCode: 503,
        endpoint: "secret",
      });
    });
    const { notifier } = makeNotifier(send, {
      callRinging: { batchSize: 1, maxDurationMs: 250 },
    });
    expect(() =>
      notifier.startCallRinging({
        callId: "failure",
        userId: "callee",
        isDeviceVisible: () => false,
      }),
    ).not.toThrow();
    await vi.waitFor(() => expect(logger.warn).toHaveBeenCalled(), {
      timeout: 1_000,
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("secret");
    expect(logger.warn.mock.calls[0]![0]).toEqual({ statusCode: 503 });
  });

  it("stopAll cancels every ringing timer without call_end notifications", async () => {
    rows.push(row("device"));
    const send = vi.fn<PushSendFn>(async () => {});
    const { notifier } = makeNotifier(send, {
      callRinging: { intervalMs: 100, pauseMs: 100 },
    });
    vi.useFakeTimers();
    try {
      notifier.startCallRinging({
        callId: "all-1",
        userId: "a",
        isDeviceVisible: () => false,
      });
      notifier.startCallRinging({
        callId: "all-2",
        userId: "b",
        isDeviceVisible: () => false,
      });
      await vi.waitFor(() => expect(send).toHaveBeenCalled(), {
        timeout: 1_000,
      });
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      notifier.stopAll();
      expect(vi.getTimerCount()).toBe(0);
      expect(
        send.mock.calls.some(
          ([, payload]) => JSON.parse(payload).kind === "call_end",
        ),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
