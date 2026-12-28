import { describe, expect, it, vi } from "vitest";
import {
  deriveKeys,
  generateDeviceKeys,
  userIdFromPublicKey,
} from "@messages/crypto";
import { DeviceRevokedError } from "./api.js";
import {
  ChatConnection,
  resolveWebSocketUrl,
  type OutgoingFrame,
} from "./websocket.js";

describe("WebSocket server address", () => {
  it("converts configured HTTP addresses and defaults to localhost in development", () => {
    expect(resolveWebSocketUrl("http://localhost:3000/")).toBe(
      "ws://localhost:3000/ws",
    );
    expect(resolveWebSocketUrl("https://messages-server.onrender.com")).toBe(
      "wss://messages-server.onrender.com/ws",
    );
    expect(resolveWebSocketUrl()).toBe("ws://localhost:3000/ws");
  });
});

class FakeSocket extends EventTarget {
  sent: string[] = [];
  closed = false;
  failSend = false;
  send(data: string) {
    if (this.failSend) throw new TypeError("Network unavailable");
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.dispatchEvent(new Event("close"));
  }
  closeWithCode(code: number) {
    const event = new Event("close");
    Object.defineProperty(event, "code", { value: code });
    this.dispatchEvent(event);
  }
  open() {
    this.dispatchEvent(new Event("open"));
  }
  frame(value: unknown) {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(value) }),
    );
  }
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("Timed out waiting for websocket test condition");
}

describe("websocket chat connection", () => {
  it("reconnectNow cancels ordinary backoff and ignores 4429 and stopped online events", async () => {
    vi.useFakeTimers();
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const sockets: FakeSocket[] = [];
    const online = new EventTarget();
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      {
        socketFactory: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        random: () => 0,
        window: online as unknown as Pick<
          Window,
          "addEventListener" | "removeEventListener"
        >,
      },
    );
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.closeWithCode(1006);
    connection.reconnectNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(2);
    sockets[1]!.closeWithCode(4429);
    connection.reconnectNow();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(sockets).toHaveLength(2);
    connection.stop();
    online.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    vi.useRealTimers();
  });

  it("sends call signals directly when authenticated and reports false otherwise", async () => {
    const socket = new FakeSocket();
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      { socketFactory: () => socket },
    );
    const frame = {
      type: "call_signal" as const,
      kind: "invite" as const,
      callId: "0123456789abcdef0123456789abcdef",
      to: "b".repeat(64),
      counter: 0,
      sentAt: Date.now(),
      ciphertext: "AA==",
    };
    expect(connection.sendCallSignal(frame)).toBe(false);
    expect(socket.sent).toHaveLength(0);
    connection.start();
    await new Promise((r) => setTimeout(r, 0));
    socket.open();
    expect(connection.sendCallSignal(frame)).toBe(false);
    socket.frame({ type: "auth_ok" });
    await new Promise((r) => setTimeout(r, 0));
    expect(connection.sendCallSignal(frame)).toBe(true);
    expect(socket.sent.map((x) => JSON.parse(x))).toContainEqual(frame);
    socket.failSend = true;
    expect(connection.sendCallSignal(frame)).toBe(false);
    socket.failSend = false;
    socket.close();
    expect(connection.sendCallSignal(frame)).toBe(false);
    connection.stop();
    expect(connection.sendCallSignal(frame)).toBe(false);
    connection.start();
    await new Promise((r) => setTimeout(r, 0));
    const next = socket;
    next.open();
    next.frame({ type: "auth_ok" });
    await new Promise((r) => setTimeout(r, 0));
    expect(
      socket.sent
        .map((x) => JSON.parse(x))
        .filter((x: { type: string }) => x.type === "call_signal"),
    ).toHaveLength(1);
    connection.stop();
  });

  it("passes call frames through to the frame handler without acknowledging them", async () => {
    const socket = new FakeSocket();
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const onFrame = vi.fn();
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame },
      { socketFactory: () => socket },
    );
    connection.start();
    await new Promise((r) => setTimeout(r, 0));
    socket.open();
    socket.frame({ type: "auth_ok" });
    await new Promise((r) => setTimeout(r, 0));
    const frames = [
      { type: "call_signal", kind: "invite" },
      { type: "call_failed", code: "busy" },
      { type: "call_taken" },
      { type: "call_ended", reason: "timeout" },
    ];
    for (const frame of frames) socket.frame(frame);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(
      onFrame.mock.calls.map(([f]) => (f as { type: string }).type),
    ).toEqual(frames.map((f) => f.type));
    expect(
      socket.sent
        .map((x) => JSON.parse(x))
        .some((f: { type: string }) => f.type === "ack"),
    ).toBe(false);
    expect(connection.hasSeen("call_signal")).toBe(false);
    connection.stop();
  });

  it("pings after idle and closes after the heartbeat timeout", async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const states: string[] = [];
    const doc = Object.assign(new EventTarget(), {
      visibilityState: "visible" as DocumentVisibilityState,
    });
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: (state) => states.push(state), onFrame: vi.fn() },
      {
        socketFactory: () => socket,
        heartbeatIdleMs: 25,
        heartbeatTimeoutMs: 10,
        document: doc,
      },
    );
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    socket.open();
    socket.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(24);
    expect(socket.sent.map((value) => JSON.parse(value).type)).not.toContain(
      "ping",
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.sent.map((value) => JSON.parse(value).type)).toContain(
      "ping",
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(socket.closed).toBe(true);
    expect(states).toContain("offline");
    connection.stop();
    vi.useRealTimers();
  });

  it("ignores close, error, and message events from the timed-out socket", async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const states: string[] = [];
    const doc = Object.assign(new EventTarget(), {
      visibilityState: "visible" as DocumentVisibilityState,
    });
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: (state) => states.push(state), onFrame: vi.fn() },
      {
        socketFactory: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        heartbeatIdleMs: 10,
        heartbeatTimeoutMs: 10,
        heartbeatMinIntervalMs: 5,
        document: doc,
        random: () => 0,
      },
    );
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    const oldSocket = sockets[0]!;
    oldSocket.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(20);
    expect(oldSocket.closed).toBe(true);
    const statesAfterTimeout = [...states];
    oldSocket.frame({ type: "message", id: "late-frame" });
    oldSocket.dispatchEvent(new Event("error"));
    oldSocket.close();
    expect(states).toEqual(statesAfterTimeout);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sockets).toHaveLength(2);
    connection.stop();
    vi.useRealTimers();
  });

  it("resets heartbeat on any frame and pauses while hidden until visibility returns", async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const doc = Object.assign(new EventTarget(), {
      visibilityState: "visible" as DocumentVisibilityState,
    });
    const win = new EventTarget();
    const removeVisibilityListener = vi.spyOn(doc, "removeEventListener");
    const removeOnlineListener = vi.spyOn(win, "removeEventListener");
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      {
        socketFactory: () => socket,
        heartbeatIdleMs: 25,
        heartbeatTimeoutMs: 10,
        heartbeatMinIntervalMs: 5,
        document: doc,
        window: win,
      },
    );
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    socket.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(20);
    socket.frame({ type: "unrelated" });
    await vi.advanceTimersByTimeAsync(20);
    expect(socket.sent.map((value) => JSON.parse(value).type)).not.toContain(
      "ping",
    );
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(60);
    expect(socket.sent.map((value) => JSON.parse(value).type)).not.toContain(
      "ping",
    );
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(
      socket.sent
        .map((value) => JSON.parse(value).type)
        .filter((type) => type === "ping"),
    ).toHaveLength(1);
    win.dispatchEvent(new Event("online"));
    expect(
      socket.sent
        .map((value) => JSON.parse(value).type)
        .filter((type) => type === "ping"),
    ).toHaveLength(1);
    connection.stop();
    expect(removeVisibilityListener).toHaveBeenCalledWith(
      "visibilitychange",
      expect.any(Function),
    );
    expect(removeOnlineListener).toHaveBeenCalledWith(
      "online",
      expect.any(Function),
    );
    vi.useRealTimers();
  });

  it("calls injected timers without a receiver for ack, send timeout, reconnect, and stop", async () => {
    vi.useFakeTimers();
    const nativeSet = globalThis.setTimeout;
    const nativeClear = globalThis.clearTimeout;
    const setTimer = vi.fn(function (
      this: unknown,
      handler: TimerHandler,
      ms?: number,
    ) {
      if (this !== undefined) throw new TypeError("Illegal invocation");
      return nativeSet(handler, ms);
    }) as unknown as typeof setTimeout;
    const clearTimer = vi.fn(function (this: unknown, handle: number) {
      if (this !== undefined) throw new TypeError("Illegal invocation");
      nativeClear(handle);
    }) as typeof clearTimeout;
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const sockets: FakeSocket[] = [];
    const onSendTimeout = vi.fn();
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn(), onSendTimeout },
      {
        socketFactory: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        setTimer,
        clearTimer: clearTimer as unknown as typeof clearTimeout,
        random: () => 0,
        sendTimeoutMs: 100,
      },
    );
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.open();
    sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.frame({ type: "message", id: "message-1" });
    await vi.advanceTimersByTimeAsync(50);
    expect(sockets[0]!.sent.map((value) => JSON.parse(value).type)).toContain(
      "ack",
    );
    connection.send({
      type: "send",
      clientMsgId: "send-1",
      to: "02",
      ciphertext: "c",
      senderCopy: "s",
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(onSendTimeout).toHaveBeenCalledWith("send-1");
    expect(setTimer).toHaveBeenCalled();
    sockets[0]!.close();
    await vi.advanceTimersByTimeAsync(800);
    expect(sockets).toHaveLength(2);
    sockets[1]!.frame({ type: "message", id: "message-stop" });
    sockets[1]!.open();
    sockets[1]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    sockets[1]!.frame({ type: "message", id: "message-stop-2" });
    await vi.advanceTimersByTimeAsync(0);
    connection.stop();
    expect(clearTimer).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(2);
    vi.useRealTimers();
  });

  it("uses default global timers as free functions", async () => {
    vi.useFakeTimers();
    const nativeSet = globalThis.setTimeout;
    const nativeClear = globalThis.clearTimeout;
    vi.stubGlobal(
      "setTimeout",
      function (this: unknown, handler: TimerHandler, ms?: number) {
        if (this !== undefined) throw new TypeError("Illegal invocation");
        return nativeSet(handler, ms);
      },
    );
    vi.stubGlobal("clearTimeout", function (this: unknown, handle: number) {
      if (this !== undefined) throw new TypeError("Illegal invocation");
      nativeClear(handle);
    });
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const socket = new FakeSocket();
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      { socketFactory: () => socket as never },
    );
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    socket.open();
    socket.frame({ type: "auth_ok" });
    socket.close();
    await vi.advanceTimersByTimeAsync(800);
    connection.stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("authenticates first and flushes queued frames only after auth_ok", async () => {
    const socket = new FakeSocket();
    const socketFactory = vi.fn(() => socket as never);
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      { socketFactory },
    );
    const outgoing: OutgoingFrame = {
      type: "send",
      clientMsgId: "01".repeat(16),
      to: "02".repeat(32),
      ciphertext: "cipher",
      senderCopy: "copy",
    };
    connection.send(outgoing);
    connection.start();
    await waitFor(() => socketFactory.mock.calls.length === 1);
    socket.open();
    expect(JSON.parse(socket.sent[0]!)).toMatchObject({
      type: "auth",
      callResume: true,
    });
    expect(socket.sent).toHaveLength(1);
    socket.frame({ type: "auth_ok", userId: "0".repeat(64) });
    await waitFor(() => socket.sent.length === 3);
    expect(JSON.parse(socket.sent[1]!)).toEqual({
      type: "visibility",
      visible: false,
    });
    expect(JSON.parse(socket.sent[2]!)).toEqual(outgoing);
    connection.stop();
  });

  it("pauses queued sends until clear metadata loads and drops cleared-peer retries", async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      {
        socketFactory: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        random: () => 0,
      },
    );
    const outgoing: OutgoingFrame = {
      type: "send",
      clientMsgId: "03".repeat(16),
      to: "04".repeat(32),
      ciphertext: "cipher",
      senderCopy: "copy",
    };
    connection.setSendingPaused(true);
    connection.send(outgoing);
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.open();
    sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets[0]!.sent.map((value) => JSON.parse(value).type)).toEqual([
      "auth",
      "visibility",
    ]);

    connection.setSendingPaused(false);
    expect(JSON.parse(sockets[0]!.sent[2]!)).toEqual(outgoing);
    connection.clearPeer(outgoing.to);
    sockets[0]!.close();
    await vi.advanceTimersByTimeAsync(800);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    sockets[1]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets[1]!.sent.map((value) => JSON.parse(value).type)).toEqual([
      "auth",
      "visibility",
    ]);
    connection.stop();
    vi.useRealTimers();
  });

  it("handles device revocation once and does not schedule timers", async () => {
    vi.useFakeTimers();
    const derived = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const device = generateDeviceKeys();
    const deviceKeys = {
      identityPublicKey: derived.identity.publicKey,
      encryption: derived.encryption,
      historyKey: derived.historyKey,
      device,
    };
    const onRevoked = vi.fn();
    const setTimer = vi.fn((callback: TimerHandler, _ms?: number) =>
      setTimeout(callback, _ms),
    );
    const login = vi.fn().mockRejectedValue(new DeviceRevokedError());
    const states: string[] = [];
    const connection = new ChatConnection(
      deviceKeys,
      null,
      {
        onState: (state) => states.push(state),
        onFrame: vi.fn(),
        onRevoked,
      },
      {
        login,
        setTimer: setTimer as unknown as typeof setTimeout,
        clearTimer: clearTimeout,
      },
    );
    await expect(connection.refreshSession()).rejects.toBeInstanceOf(
      DeviceRevokedError,
    );
    await expect(connection.refreshSession()).rejects.toBeInstanceOf(
      DeviceRevokedError,
    );
    expect(onRevoked).toHaveBeenCalledTimes(1);
    expect(login).toHaveBeenCalledTimes(1);
    expect((connection as unknown as { state: string }).state).toBe("offline");
    expect(setTimer).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("renews immediately after session_ended and handles revoked devices once", async () => {
    vi.useFakeTimers();
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const socket = new FakeSocket();
    const login = vi.fn().mockRejectedValue(new DeviceRevokedError());
    const onRevoked = vi.fn();
    const setTimer = vi.fn((callback: TimerHandler, ms?: number) =>
      setTimeout(callback, ms),
    );
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn(), onRevoked },
      {
        socketFactory: () => socket,
        login,
        setTimer: setTimer as unknown as typeof setTimeout,
        clearTimer: clearTimeout,
      },
    );
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    socket.frame({ type: "session_ended" });
    await vi.advanceTimersByTimeAsync(0);
    expect(login).toHaveBeenCalledTimes(1);
    expect(onRevoked).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    connection.stop();
    vi.useRealTimers();
  });

  it("does not renew twice when session_ended is followed by close 4401", async () => {
    vi.useFakeTimers();
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const socket = new FakeSocket();
    const login = vi.fn().mockResolvedValue({
      token: "b".repeat(43),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      userId: userIdFromPublicKey(keys.identity.publicKey),
    });
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      { socketFactory: () => socket, login },
    );
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    socket.frame({ type: "session_ended" });
    await vi.advanceTimersByTimeAsync(0);
    socket.closeWithCode(4401);
    await vi.advanceTimersByTimeAsync(0);
    expect(login).toHaveBeenCalledTimes(1);
    connection.stop();
    vi.useRealTimers();
  });

  it("renews after an authorization timeout and reconnects", async () => {
    vi.useFakeTimers();
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const sockets: FakeSocket[] = [];
    const login = vi.fn().mockResolvedValue({
      token: "b".repeat(43),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      userId: userIdFromPublicKey(keys.identity.publicKey),
    });
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      {
        socketFactory: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        login,
        authTimeoutMs: 100,
        random: () => 0,
      },
    );
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.open();
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets[0]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(login).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(2);
    connection.stop();
    vi.useRealTimers();
  });

  it("uses ordinary reconnect for a second authorization timeout within a minute", async () => {
    vi.useFakeTimers();
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const sockets: FakeSocket[] = [];
    const login = vi.fn().mockResolvedValue({
      token: "b".repeat(43),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      userId: userIdFromPublicKey(keys.identity.publicKey),
    });
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      {
        socketFactory: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        login,
        authTimeoutMs: 100,
        random: () => 0,
      },
    );
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.open();
    await vi.advanceTimersByTimeAsync(1_100);
    sockets[1]!.open();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(login).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sockets).toHaveLength(3);
    connection.stop();
    vi.useRealTimers();
  });

  it("cancels authorization timeout when auth_ok arrives", async () => {
    vi.useFakeTimers();
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const socket = new FakeSocket();
    const login = vi.fn();
    const setTimer = vi.fn((callback: TimerHandler, ms?: number) =>
      setTimeout(callback, ms),
    );
    const clearTimer = vi.fn((timer: ReturnType<typeof setTimeout>) =>
      clearTimeout(timer),
    );
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      {
        socketFactory: () => socket,
        login,
        authTimeoutMs: 100,
        setTimer: setTimer as unknown as typeof setTimeout,
        clearTimer: clearTimer as unknown as typeof globalThis.clearTimeout,
      },
    );
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    socket.open();
    socket.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    expect(clearTimer).toHaveBeenCalledWith(setTimer.mock.results[0]!.value);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(login).not.toHaveBeenCalled();
    expect(socket.closed).toBe(false);
    connection.stop();
    vi.useRealTimers();
  });

  it("retries a network refresh as before", async () => {
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    let attempts = 0;
    const connection = new ChatConnection(
      keys,
      null,
      { onState: vi.fn(), onFrame: vi.fn() },
      {
        login: async () => {
          attempts++;
          if (attempts === 1) throw new TypeError("offline");
          return {
            token: "recovered",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            userId: userIdFromPublicKey(keys.identity.publicKey),
          };
        },
      },
    );
    await expect(connection.refreshSession()).rejects.toBeInstanceOf(TypeError);
    await expect(connection.refreshSession()).resolves.toMatchObject({
      token: "recovered",
    });
    expect(attempts).toBe(2);
  });

  it("acks duplicate inbound ids without rendering them twice", async () => {
    const socket = new FakeSocket();
    const socketFactory = vi.fn(() => socket as never);
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const onFrame = vi.fn();
    const onState = vi.fn();
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState, onFrame },
      { socketFactory },
    );
    connection.start();
    await waitFor(() => socketFactory.mock.calls.length === 1);
    socket.open();
    socket.frame({ type: "auth_ok" });
    await waitFor(() =>
      onState.mock.calls.some(([state]) => state === "connected"),
    );
    const frame = {
      type: "message",
      id: "00000000-0000-4000-8000-000000000001",
      from: "1".repeat(64),
      ciphertext: "x",
      createdAt: new Date().toISOString(),
    };
    socket.frame(frame);
    socket.frame(frame);
    await waitFor(() =>
      socket.sent.some((value) => JSON.parse(value).type === "ack"),
    );
    expect(onFrame).toHaveBeenCalledTimes(1);
    const acks = socket.sent
      .filter((value) => JSON.parse(value).type === "ack")
      .map((value) => JSON.parse(value).ids)
      .flat();
    expect(acks).toEqual([frame.id, frame.id]);
    connection.stop();
  });

  it("drops malformed messages-erased frames", async () => {
    const socket = new FakeSocket();
    const socketFactory = vi.fn(() => socket as never);
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const onFrame = vi.fn();
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame },
      { socketFactory },
    );
    connection.start();
    await waitFor(() => socketFactory.mock.calls.length === 1);
    socket.open();
    socket.frame({ type: "auth_ok" });
    await waitFor(() => onFrame.mock.calls.length === 0);
    socket.frame({
      type: "messages_erased",
      from: "1".repeat(64),
      to: "2".repeat(64),
      upToSeq: 5,
      changeSeq: "10",
    });
    const valid = {
      type: "messages_erased",
      from: "1".repeat(64),
      to: "2".repeat(64),
      upToSeq: "5",
      changeSeq: "10",
    };
    socket.frame(valid);
    await waitFor(() => onFrame.mock.calls.length === 1);
    expect(onFrame).toHaveBeenCalledWith(valid);
    connection.stop();
  });

  it("drops malformed own_message frames and forwards valid frames without ack", async () => {
    const socket = new FakeSocket();
    const socketFactory = vi.fn(() => socket as never);
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const onFrame = vi.fn();
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame },
      { socketFactory },
    );
    connection.start();
    await waitFor(() => socketFactory.mock.calls.length === 1);
    socket.open();
    socket.frame({ type: "auth_ok" });
    await waitFor(() => connection.currentToken() !== null);
    const valid = {
      type: "own_message",
      id: "00000000-0000-4000-8000-000000000001",
      to: "1".repeat(64),
      clientMsgId: "2".repeat(32),
      senderCopy: "encrypted-copy",
      createdAt: new Date().toISOString(),
      seq: "123",
    };
    socket.frame({ ...valid, to: "short", seq: 123 });
    socket.frame(valid);
    await waitFor(() => onFrame.mock.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect(onFrame).toHaveBeenCalledWith(valid);
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(connection.hasSeen(valid.id)).toBe(false);
    expect(socket.sent.map((value) => JSON.parse(value).type)).not.toContain(
      "ack",
    );
    connection.stop();
  });

  it("splits acknowledgement batches at 200 IDs", async () => {
    const socket = new FakeSocket();
    const socketFactory = vi.fn(() => socket as never);
    const onState = vi.fn();
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState, onFrame: vi.fn() },
      { socketFactory },
    );
    connection.start();
    await waitFor(() => socketFactory.mock.calls.length === 1);
    socket.open();
    socket.frame({ type: "auth_ok" });
    await waitFor(() =>
      onState.mock.calls.some(([state]) => state === "connected"),
    );
    for (let index = 0; index < 205; index++) {
      socket.frame({
        type: "message",
        id: `00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`,
        from: "1".repeat(64),
        ciphertext: "x",
        createdAt: new Date().toISOString(),
      });
    }
    await waitFor(
      () =>
        socket.sent.filter((value) => JSON.parse(value).type === "ack")
          .length === 2,
    );
    const batches = socket.sent
      .filter((value) => JSON.parse(value).type === "ack")
      .map((value) => JSON.parse(value).ids as string[]);
    expect(batches.map((ids) => ids.length)).toEqual([200, 5]);
    expect(batches.every((ids) => ids.length <= 200)).toBe(true);
    connection.stop();
  });
});

describe("websocket visibility reporting", () => {
  async function connectionWithDocument(
    initial: DocumentVisibilityState = "visible",
  ) {
    const socket = new FakeSocket();
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const doc = new EventTarget() as Document;
    let visibilityState = initial;
    Object.defineProperty(doc, "visibilityState", {
      get: () => visibilityState,
    });
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      { socketFactory: () => socket, document: doc },
    );
    connection.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    socket.open();
    return {
      socket,
      doc,
      connection,
      setVisibility: (value: DocumentVisibilityState) => {
        visibilityState = value;
      },
    };
  }
  const visibilityFrames = (socket: FakeSocket) =>
    socket.sent
      .map((value) => JSON.parse(value) as { type: string; visible?: boolean })
      .filter((frame) => frame.type === "visibility");

  it("reports a visible tab after authentication", async () => {
    const { socket, connection } = await connectionWithDocument("visible");
    expect(visibilityFrames(socket)).toEqual([]);
    socket.frame({ type: "auth_ok" });
    await waitFor(() => visibilityFrames(socket).length === 1);
    expect(visibilityFrames(socket)).toEqual([
      { type: "visibility", visible: true },
    ]);
    const types = socket.sent.map((value) => JSON.parse(value).type);
    expect(types.indexOf("visibility")).toBeGreaterThan(types.indexOf("auth"));
    connection.stop();
  });
  it("reports a hidden tab after authentication", async () => {
    const { socket, connection } = await connectionWithDocument("hidden");
    socket.frame({ type: "auth_ok" });
    await waitFor(() => visibilityFrames(socket).length === 1);
    expect(visibilityFrames(socket)).toEqual([
      { type: "visibility", visible: false },
    ]);
    connection.stop();
  });
  it("reports every visibility change", async () => {
    const { socket, doc, connection, setVisibility } =
      await connectionWithDocument("visible");
    socket.frame({ type: "auth_ok" });
    await waitFor(() => visibilityFrames(socket).length === 1);
    setVisibility("hidden");
    doc.dispatchEvent(new Event("visibilitychange"));
    setVisibility("visible");
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(visibilityFrames(socket)).toEqual([
      { type: "visibility", visible: true },
      { type: "visibility", visible: false },
      { type: "visibility", visible: true },
    ]);
    connection.stop();
  });
  it("does not report visibility before authentication or after stop", async () => {
    const { socket, doc, connection, setVisibility } =
      await connectionWithDocument("visible");
    setVisibility("hidden");
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(visibilityFrames(socket)).toEqual([]);
    socket.frame({ type: "auth_ok" });
    await waitFor(() => visibilityFrames(socket).length === 1);
    connection.stop();
    setVisibility("visible");
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(visibilityFrames(socket)).toEqual([
      { type: "visibility", visible: false },
    ]);
  });
});

describe("websocket reconnect visibility", () => {
  function makeConnection(
    initial: DocumentVisibilityState = "visible",
    random = 0.5,
  ) {
    vi.useFakeTimers();
    const keys = deriveKeys(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    const sockets: FakeSocket[] = [];
    const doc = new EventTarget() as Document;
    let visibilityState = initial;
    Object.defineProperty(doc, "visibilityState", {
      get: () => visibilityState,
    });
    const delays: number[] = [];
    const connection = new ChatConnection(
      keys,
      {
        token: "a".repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
      },
      { onState: vi.fn(), onFrame: vi.fn() },
      {
        socketFactory: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        random: () => random,
        setTimer: ((callback: TimerHandler, delay?: number) => {
          delays.push(Number(delay ?? 0));
          return setTimeout(callback, delay);
        }) as typeof setTimeout,
        document: doc,
      },
    );
    return {
      connection,
      doc,
      sockets,
      delays,
      setVisibility(value: DocumentVisibilityState) {
        visibilityState = value;
      },
    };
  }

  async function drainConnect() {
    await vi.advanceTimersByTimeAsync(0);
  }

  it("caps visible ordinary retries at five seconds after many failures", async () => {
    const { connection, sockets, delays } = makeConnection("visible", 0.999);
    connection.start();
    await drainConnect();
    for (let attempt = 0; attempt < 7; attempt++) {
      sockets.at(-1)!.closeWithCode(1006);
      const delay = delays.at(-1)!;
      if (attempt >= 3) expect(delay).toBeLessThanOrEqual(6_000);
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(sockets).toHaveLength(8);
    connection.stop();
    vi.useRealTimers();
  });

  it("keeps hidden ordinary retries growing to thirty seconds", async () => {
    const { connection, sockets, delays } = makeConnection("hidden");
    connection.start();
    await drainConnect();
    for (let attempt = 0; attempt < 6; attempt++) {
      sockets.at(-1)!.closeWithCode(1006);
      await vi.advanceTimersByTimeAsync(delays.at(-1)!);
    }
    expect(delays.slice(-6)).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000,
    ]);
    connection.stop();
    vi.useRealTimers();
  });

  it("reconnects immediately when visibility returns during ordinary backoff", async () => {
    const { connection, doc, sockets, delays, setVisibility } =
      makeConnection("hidden");
    connection.start();
    await drainConnect();
    sockets[0]!.closeWithCode(1006);
    expect(delays.at(-1)).toBe(1_000);
    setVisibility("visible");
    doc.dispatchEvent(new Event("visibilitychange"));
    await drainConnect();
    expect(sockets).toHaveLength(2);
    connection.stop();
    vi.useRealTimers();
  });

  it("does not shorten a protected 4429 retry when visibility returns", async () => {
    const { connection, doc, sockets, setVisibility } =
      makeConnection("hidden");
    connection.start();
    await drainConnect();
    sockets[0]!.closeWithCode(4429);
    setVisibility("visible");
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    connection.stop();
    vi.useRealTimers();
  });

  it("removes its visibility listener on stop", async () => {
    const { connection, doc, sockets, setVisibility } =
      makeConnection("hidden");
    connection.start();
    await drainConnect();
    sockets[0]!.closeWithCode(1006);
    connection.stop();
    setVisibility("visible");
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    vi.useRealTimers();
  });
});
