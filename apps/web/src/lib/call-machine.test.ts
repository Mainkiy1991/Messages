import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  CALL_SIGNAL_MAX_LENGTH,
  CALL_SIGNAL_MAX_PLAINTEXT_BYTES,
  bytesToHex,
  decryptCallSignal,
  deriveKeys,
  encryptCallSignal,
  type CallSignalKind,
} from "@messages/crypto";
import {
  CALL_SEEN_LIMIT,
  CallMachine,
  type CallSignalFrame,
} from "./call-machine.js";

const alice = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);
const bob = deriveKeys(
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
);
const carol = deriveKeys(
  "letter advice cage absurd amount doctor acoustic avoid letter advice cage above",
);
const aid = bytesToHex(alice.identity.publicKey),
  bid = bytesToHex(bob.identity.publicKey),
  cid = bytesToHex(carol.identity.publicKey);
const callId = "0123456789abcdef0123456789abcdef";
const payload = new Uint8Array([1, 2, 3]);
type Side = {
  machine: CallMachine;
  frames: CallSignalFrame[];
  signals: unknown[];
  changes: string[];
  getPeerKey: ReturnType<typeof vi.fn>;
  ctl: { send: boolean };
  controls: { type: "call_resume" | "call_leave"; callId: string }[];
  resumed: ReturnType<typeof vi.fn>;
};
function side(
  keys: typeof alice,
  id: string,
  peerKeys: Record<string, typeof alice> = {},
  ctl: { send: boolean } = { send: true },
): Side {
  const frames: CallSignalFrame[] = [],
    signals: unknown[] = [],
    controls: { type: "call_resume" | "call_leave"; callId: string }[] = [],
    changes: string[] = [];
  const getPeerKey = vi.fn(
    async (peerId: string) => peerKeys[peerId]!.encryption.publicKey,
  );
  const resumed = vi.fn();
  const machine = new CallMachine({
    selfId: id,
    encryptionPrivateKey: keys.encryption.privateKey,
    getPeerKey,
    sendFrame: (f) => {
      if (ctl.send) frames.push(f);
      return ctl.send;
    },
    sendControl: (f) => {
      controls.push(f);
      return true;
    },
    onSignal: (s) => signals.push(s),
    onChange: (s) => changes.push(s.phase),
    onCallResumed: resumed,
  });
  return {
    machine,
    frames,
    signals,
    changes,
    getPeerKey,
    ctl,
    controls,
    resumed,
  };
}
const sides = () =>
  [
    side(alice, aid, { [bid]: bob, [cid]: carol }),
    side(bob, bid, { [aid]: alice, [cid]: carol }),
  ] as const;
async function forward(frame: CallSignalFrame, from: string, target: Side) {
  await target.machine.handleFrame({
    type: frame.type,
    kind: frame.kind,
    callId: frame.callId,
    from,
    counter: frame.counter,
    sentAt: frame.sentAt,
    ciphertext: frame.ciphertext,
  });
}
type Phase = "outgoing" | "incoming" | "connecting" | "active";
async function toPhase(phase: Phase) {
  const [a, b] = sides();
  await a.machine.start(bid);
  const callId = (a.machine.getState() as { callId: string }).callId;
  if (phase === "outgoing") return { a, b, callId, target: a };
  await forward(a.frames[0]!, aid, b);
  if (phase === "incoming") return { a, b, callId, target: b };
  b.machine.accept();
  await forward(b.frames[0]!, bid, a);
  if (phase === "connecting") return { a, b, callId, target: a };
  a.machine.markConnected();
  b.machine.markConnected();
  return { a, b, callId, target: a };
}
function signalFrame(
  senderKeys: typeof alice,
  senderId: string,
  recipientKeys: typeof alice,
  recipientId: string,
  kind: CallSignalKind,
  id: string,
  counter: number,
) {
  const sentAt = Date.now();
  return {
    type: "call_signal",
    kind,
    callId: id,
    from: senderId,
    counter,
    sentAt,
    ciphertext: encryptCallSignal({
      senderEncryptionPrivateKey: senderKeys.encryption.privateKey,
      recipientEncryptionPublicKey: recipientKeys.encryption.publicKey,
      senderId,
      recipientId,
      kind,
      callId: id,
      counter,
      sentAt,
      plaintext: payload,
    }),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
function forgedInvite(
  from = aid,
  id = callId,
  sentAt = Date.now(),
  counter = 0,
) {
  return {
    type: "call_signal",
    kind: "invite",
    callId: id,
    from,
    counter,
    sentAt,
    ciphertext: encryptCallSignal({
      senderEncryptionPrivateKey: alice.encryption.privateKey,
      recipientEncryptionPublicKey: bob.encryption.publicKey,
      senderId: aid,
      recipientId: bid,
      kind: "invite",
      callId: id,
      counter,
      sentAt,
      plaintext: payload,
    }),
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => vi.useRealTimers());

describe("CallMachine", () => {
  it("runs a full call: invite, accept, connected, end", async () => {
    const [a, b] = sides();
    await a.machine.start(bid);
    await forward(a.frames[0]!, aid, b);
    b.machine.accept();
    await forward(b.frames[0]!, bid, a);
    a.machine.markConnected();
    b.machine.markConnected();
    a.machine.hangUp();
    await forward(a.frames[1]!, aid, b);
    expect([
      a.changes,
      b.machine.getState().phase,
      b.machine.getState(),
    ]).toMatchObject([
      ["outgoing", "connecting", "active", "idle"],
      "ended",
      { reason: "completed" },
    ]);
  });
  it("sends an invite frame with a valid shape that the peer can decrypt", async () => {
    const [a] = sides();
    await a.machine.start(bid, payload);
    const f = a.frames[0]!;
    expect(f).toEqual({
      type: "call_signal",
      kind: "invite",
      callId: expect.stringMatching(/^[0-9a-f]{32}$/u),
      to: bid,
      counter: 0,
      sentAt: Date.now(),
      ciphertext: expect.any(String),
    });
    expect(Object.keys(f)).toHaveLength(7);
    expect(f.ciphertext.length).toBeLessThanOrEqual(CALL_SIGNAL_MAX_LENGTH);
    expect(
      decryptCallSignal({
        recipientEncryptionPrivateKey: bob.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aid,
        recipientId: bid,
        kind: "invite",
        callId: f.callId,
        counter: 0,
        sentAt: f.sentAt,
        ciphertext: f.ciphertext,
      }),
    ).toEqual(payload);
  });
  it("numbers the frames of each sender separately starting from zero", async () => {
    const [a, b] = sides();
    await a.machine.start(bid);
    await forward(a.frames[0]!, aid, b);
    b.machine.accept();
    await forward(b.frames[0]!, bid, a);
    a.machine.sendIce(payload);
    a.machine.sendIce(payload);
    b.machine.sendIce(payload);
    expect(a.frames.map((f) => f.counter)).toEqual([0, 1, 2]);
    expect(b.frames.map((f) => f.counter)).toEqual([0, 1]);
  });
  it("passes decrypted payloads of invite, accept and ice to onSignal", async () => {
    const [a, b] = sides();
    await a.machine.start(bid, payload);
    await forward(a.frames[0]!, aid, b);
    b.machine.accept(payload);
    await forward(b.frames[0]!, bid, a);
    expect((b.signals[0] as { plaintext: Uint8Array }).plaintext).toEqual(
      payload,
    );
    expect((a.signals[0] as { plaintext: Uint8Array }).plaintext).toEqual(
      payload,
    );
  });
  it("gives up after 45 seconds without an answer and sends cancel", async () => {
    const [a] = sides();
    await a.machine.start(bid);
    vi.advanceTimersByTime(44_999);
    expect(a.machine.getState().phase).toBe("outgoing");
    vi.advanceTimersByTime(1);
    expect(a.frames[1]?.kind).toBe("cancel");
    expect(a.frames[1]?.counter).toBe(1);
    expect(a.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "no_answer",
    });
  });
  it("ends with rejected when the peer rejects", async () => {
    const [a, b] = sides();
    await a.machine.start(bid);
    await forward(a.frames[0]!, aid, b);
    b.machine.hangUp();
    await forward(b.frames[0]!, bid, a);
    expect(a.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "rejected",
    });
  });
  it("tells the incoming side that the caller cancelled", async () => {
    const [a, b] = sides();
    await a.machine.start(bid);
    await forward(a.frames[0]!, aid, b);
    a.machine.hangUp();
    await forward(a.frames[1]!, aid, b);
    expect(b.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
  });
  it("ends a connecting call after 30 seconds and sends end", async () => {
    const [a, b] = sides();
    await a.machine.start(bid);
    await forward(a.frames[0]!, aid, b);
    b.machine.accept();
    await forward(b.frames[0]!, bid, a);
    vi.advanceTimersByTime(30_000);
    expect(a.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "connect_timeout",
    });
    expect(b.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "connect_timeout",
    });
    expect(a.frames.at(-1)?.kind).toBe("end");
  });
  it("stops the connect timer once the media layer reports connected", async () => {
    const [a, b] = sides();
    await a.machine.start(bid);
    await forward(a.frames[0]!, aid, b);
    b.machine.accept();
    await forward(b.frames[0]!, bid, a);
    a.machine.markConnected();
    b.machine.markConnected();
    vi.advanceTimersByTime(60_000);
    expect(a.machine.getState().phase).toBe("active");
    expect(b.machine.getState().phase).toBe("active");
  });
  it("pauses an active call once and expires 30 seconds after the first disconnect", async () => {
    const { target } = await toPhase("active");
    target.machine.socketState(false);
    vi.advanceTimersByTime(12_000);
    target.machine.socketState(false);
    target.machine.peerConnectionState("disconnected");
    vi.advanceTimersByTime(17_999);
    expect(target.machine.getState()).toMatchObject({
      phase: "active",
      reconnecting: true,
    });
    vi.advanceTimersByTime(1);
    expect(target.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "connection_lost",
    });
  });
  it("treats failed after connection as a pause and notifies media on peer resume", async () => {
    const { target, callId } = await toPhase("active");
    target.machine.peerConnectionState("failed");
    expect(target.machine.getState()).toMatchObject({
      phase: "active",
      reconnecting: true,
    });
    vi.advanceTimersByTime(29_999);
    expect(target.machine.getState().phase).toBe("active");
    await target.machine.handleFrame({ type: "call_peer_resumed", callId });
    expect(target.resumed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(target.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "connection_lost",
    });
  });
  it("waits for call_resumed and both recovery conditions before removing pause", async () => {
    const { target, callId } = await toPhase("active");
    target.machine.socketState(false);
    target.machine.peerConnectionState("disconnected");
    target.machine.socketState(true);
    expect(target.controls).toContainEqual({ type: "call_resume", callId });
    target.machine.peerConnectionState("connected");
    expect(target.machine.getState()).toMatchObject({
      phase: "active",
      reconnecting: true,
    });
    await target.machine.handleFrame({ type: "call_resumed", callId });
    expect(target.resumed).toHaveBeenCalledTimes(1);
    expect(target.machine.getState()).toMatchObject({
      phase: "active",
      reconnecting: false,
    });
    vi.advanceTimersByTime(30_000);
    expect(target.machine.getState().phase).toBe("active");
  });
  it("resends call_resume after another socket loss before the first resume ack", async () => {
    const { target, callId } = await toPhase("active");
    target.machine.socketState(false);
    target.machine.socketState(true);
    target.machine.socketState(false);
    target.machine.socketState(true);
    expect(
      target.controls.filter((frame) => frame.type === "call_resume"),
    ).toHaveLength(2);
    await target.machine.handleFrame({ type: "call_resumed", callId });
    expect(target.machine.getState()).toMatchObject({
      phase: "active",
      reconnecting: false,
    });
    vi.advanceTimersByTime(30_000);
    expect(target.machine.getState().phase).toBe("active");
  });
  it("ends on unknown_call while resuming", async () => {
    const { target, callId } = await toPhase("active");
    target.machine.socketState(false);
    target.machine.socketState(true);
    await target.machine.handleFrame({
      type: "call_failed",
      callId,
      code: "unknown_call",
    });
    expect(target.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "connection_lost",
    });
  });
  it("ends an incoming call immediately on socket loss without resuming it", async () => {
    const [, target] = sides();
    await target.machine.handleFrame(forgedInvite());
    target.machine.socketState(false);
    expect(target.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "connection_lost",
    });
    expect(target.controls).toEqual([]);
    const page = side(bob, bid, { [aid]: alice });
    await page.machine.handleFrame(forgedInvite());
    page.machine.pageHide();
    expect(page.machine.getState().phase).toBe("incoming");
    expect(page.controls).toEqual([]);
  });
  it("defers hangup during pause until call_resumed", async () => {
    const { target, callId } = await toPhase("active");
    target.machine.socketState(false);
    target.ctl.send = false;
    target.machine.hangUp();
    expect(target.machine.getState().phase).toBe("idle");
    expect(target.frames).toHaveLength(1);
    expect(target.frames.some((frame) => frame.kind === "end")).toBe(false);
    target.ctl.send = true;
    target.machine.socketState(true);
    await target.machine.handleFrame({ type: "call_resumed", callId });
    expect(target.frames.at(-1)?.kind).toBe("end");
  });
  it("defers a connecting call end until the socket resumes", async () => {
    const { target, callId } = await toPhase("connecting");
    target.machine.socketState(false);
    expect(target.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "connection_lost",
    });
    target.machine.socketState(true);
    await target.machine.handleFrame({ type: "call_resumed", callId });
    expect(target.frames.at(-1)?.kind).toBe("end");
  });
  it("resends deferred call_resume after another socket loss and sends one end", async () => {
    const { target, callId } = await toPhase("connecting");
    target.machine.socketState(false);
    target.machine.socketState(true);
    target.machine.socketState(false);
    target.machine.socketState(true);
    expect(
      target.controls.filter((frame) => frame.type === "call_resume"),
    ).toHaveLength(2);
    await target.machine.handleFrame({ type: "call_resumed", callId });
    expect(target.frames.filter((frame) => frame.kind === "end")).toHaveLength(
      1,
    );
  });
  it("keeps a new incoming call when unknown_call responds for a deferred older call", async () => {
    const target = side(alice, aid, { [bid]: bob, [cid]: carol });
    await target.machine.start(bid);
    const deferredId = (target.machine.getState() as { callId: string }).callId;
    target.machine.socketState(false);
    target.machine.socketState(true);
    const incomingId = "fedcba9876543210fedcba9876543210";
    await target.machine.handleFrame(
      signalFrame(carol, cid, alice, aid, "invite", incomingId, 0),
    );
    await target.machine.handleFrame({
      type: "call_failed",
      callId: deferredId,
      code: "unknown_call",
    });
    expect(target.machine.getState()).toMatchObject({
      phase: "incoming",
      callId: incomingId,
    });
    expect(target.machine.hangUp()).toBe(true);
  });
  it("ignores unknown_call until call_resume has actually been sent for that id", async () => {
    const target = side(alice, aid, { [bid]: bob, [cid]: carol });
    await target.machine.start(bid);
    const deferredId = (target.machine.getState() as { callId: string }).callId;
    target.machine.socketState(false);
    const incomingId = "fedcba9876543210fedcba9876543210";
    await target.machine.handleFrame(
      signalFrame(carol, cid, alice, aid, "invite", incomingId, 0),
    );
    await target.machine.handleFrame({
      type: "call_failed",
      callId: deferredId,
      code: "unknown_call",
    });
    target.machine.dismiss();
    target.machine.socketState(true);
    expect(target.controls).toContainEqual({
      type: "call_resume",
      callId: deferredId,
    });
  });
  it("sends deferred end after its own resume while preserving a new incoming call", async () => {
    const target = side(alice, aid, { [bid]: bob, [cid]: carol });
    await target.machine.start(bid);
    const deferredId = (target.machine.getState() as { callId: string }).callId;
    target.machine.socketState(false);
    target.machine.socketState(true);
    const incomingId = "fedcba9876543210fedcba9876543210";
    await target.machine.handleFrame(
      signalFrame(carol, cid, alice, aid, "invite", incomingId, 0),
    );
    await target.machine.handleFrame({
      type: "call_resumed",
      callId: deferredId,
    });
    expect(target.frames.at(-1)?.kind).toBe("end");
    expect(target.machine.getState()).toMatchObject({
      phase: "incoming",
      callId: incomingId,
    });
  });
  it("marks an unanswered incoming call as missed after 45 seconds without sending anything", async () => {
    const [, b] = sides();
    await b.machine.handleFrame(forgedInvite());
    vi.advanceTimersByTime(45_000);
    expect(b.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "missed",
    });
    expect(b.frames).toHaveLength(0);
  });
  it("ends an incoming call with taken_elsewhere only for the matching call id", async () => {
    const [, b] = sides();
    await b.machine.handleFrame(forgedInvite());
    await b.machine.handleFrame({
      type: "call_taken",
      callId: "11111111111111111111111111111111",
    });
    expect(b.machine.getState().phase).toBe("incoming");
    await b.machine.handleFrame({ type: "call_taken", callId });
    expect(b.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "taken_elsewhere",
    });
    const idle = side(bob, bid, { [aid]: alice });
    await idle.machine.handleFrame({ type: "call_taken", callId });
    expect(idle.machine.getState()).toEqual({ phase: "idle" });
    for (const phase of ["outgoing", "connecting", "active"] as const) {
      const setup = await toPhase(phase);
      const before = setup.target.machine.getState();
      await setup.target.machine.handleFrame({
        type: "call_taken",
        callId: setup.callId,
      });
      expect(setup.target.machine.getState()).toEqual(before);
    }
  });
  it("maps call_ended reasons to end reasons by phase", async () => {
    const reasons = [
      [
        "rejected",
        {
          outgoing: "rejected",
          incoming: "rejected_elsewhere",
          connecting: "rejected",
          active: "rejected",
        },
      ],
      [
        "timeout",
        {
          outgoing: "no_answer",
          incoming: "missed",
          connecting: "completed",
          active: "completed",
        },
      ],
      [
        "peer_offline",
        {
          outgoing: "peer_offline",
          incoming: "peer_offline",
          connecting: "peer_offline",
          active: "peer_offline",
        },
      ],
      [
        "unknown",
        {
          outgoing: "failed",
          incoming: "failed",
          connecting: "failed",
          active: "failed",
        },
      ],
    ] as const;
    for (const phase of [
      "outgoing",
      "incoming",
      "connecting",
      "active",
    ] as const) {
      for (const [reason, expected] of reasons) {
        const { target, callId: activeId } = await toPhase(phase);
        const before = target.machine.getState();
        await target.machine.handleFrame({
          type: "call_ended",
          callId: "11111111111111111111111111111111",
          reason,
        });
        expect(target.machine.getState()).toEqual(before);
        await target.machine.handleFrame({
          type: "call_ended",
          callId: activeId,
          reason,
        });
        expect(target.machine.getState()).toMatchObject({
          phase: "ended",
          reason: expected[phase],
        });
      }
    }
    const idle = side(alice, aid, { [bid]: bob });
    await idle.machine.handleFrame({
      type: "call_ended",
      callId,
      reason: "timeout",
    });
    expect(idle.machine.getState()).toEqual({ phase: "idle" });
  });
  it("maps call_failed codes to end reasons and ignores other call ids", async () => {
    for (const [code, expected] of [
      ["offline", "offline"],
      ["busy", "busy"],
      ["not_allowed", "not_allowed"],
      ["rate_limited", "rate_limited"],
      ["invalid_time", "clock"],
      ["unknown_call", "gone"],
      ["already_in_call", "failed"],
      ["self_call", "failed"],
      ["stale_counter", "failed"],
      ["invalid_state", "failed"],
      ["unexpected", "failed"],
    ] as const) {
      const [a] = sides();
      await a.machine.start(bid);
      const before = a.machine.getState();
      await a.machine.handleFrame({
        type: "call_failed",
        callId: "11111111111111111111111111111111",
        code,
      });
      const activeId = (a.machine.getState() as { callId: string }).callId;
      expect(a.machine.getState()).toEqual(before);
      expect(a.frames.map((f) => f.kind)).toEqual(["invite"]);
      const ignored = side(alice, aid, { [bid]: bob });
      await ignored.machine.handleFrame({ type: "call_failed", callId, code });
      expect(ignored.machine.getState()).toEqual({ phase: "idle" });
      await a.machine.handleFrame({
        type: "call_failed",
        callId: activeId,
        code,
      });
      expect(a.machine.getState()).toMatchObject({
        phase: "ended",
        reason: expected,
      });
      if (!["invalid_time", "stale_counter", "invalid_state"].includes(code))
        expect(a.frames.map((f) => f.kind)).toEqual(["invite"]);
    }
  });
  it("sends a best effort end frame after call_failed with invalid_time, stale_counter or invalid_state", async () => {
    for (const code of [
      "invalid_time",
      "stale_counter",
      "invalid_state",
    ] as const) {
      for (const phase of [
        "outgoing",
        "incoming",
        "connecting",
        "active",
      ] as const) {
        const { target, callId: activeId } = await toPhase(phase);
        const initialKinds = target.frames.map((f) => f.kind);
        await target.machine.handleFrame({
          type: "call_failed",
          callId: activeId,
          code,
        });
        expect(target.machine.getState()).toMatchObject({ phase: "ended" });
        expect(target.frames.map((f) => f.kind)).toEqual([
          ...initialKinds,
          phase === "outgoing"
            ? "cancel"
            : phase === "incoming"
              ? "reject"
              : "end",
        ]);
      }
    }
  });
  it("ignores a replayed invite, also after the call ended", async () => {
    const [, b] = sides();
    const frame = forgedInvite();
    await b.machine.handleFrame(frame);
    await b.machine.handleFrame(frame);
    expect(b.getPeerKey).toHaveBeenCalledTimes(1);
    expect(b.machine.getState().phase).toBe("incoming");
    await b.machine.handleFrame({ type: "call_taken", callId });
    expect(b.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "taken_elsewhere",
    });
    b.machine.dismiss();
    expect(b.machine.getState()).toEqual({ phase: "idle" });
    await b.machine.handleFrame(frame);
    expect(b.getPeerKey).toHaveBeenCalledTimes(1);
    expect(b.machine.getState()).toEqual({ phase: "idle" });
  });
  it("accepts frames exactly 60 seconds old or ahead and ignores older or newer ones", async () => {
    for (const delta of [-60_000, 60_000, -60_001, 60_001]) {
      const [, b] = sides();
      await b.machine.handleFrame(
        forgedInvite(aid, callId, Date.now() + delta),
      );
      expect(b.machine.getState().phase).toBe(
        Math.abs(delta) === 60_000 ? "incoming" : "idle",
      );
    }
  });
  it("ignores ice frames with an equal or lower counter and does not advance the counter for forged frames", async () => {
    const [a, b] = sides();
    await a.machine.start(bid);
    await forward(a.frames[0]!, aid, b);
    b.machine.accept();
    await forward(b.frames[0]!, bid, a);
    const activeId = (a.machine.getState() as { callId: string }).callId;
    const mk = (n: number) =>
      encryptCallSignal({
        senderEncryptionPrivateKey: bob.encryption.privateKey,
        recipientEncryptionPublicKey: alice.encryption.publicKey,
        senderId: bid,
        recipientId: aid,
        kind: "ice",
        callId: activeId,
        counter: n,
        sentAt: Date.now(),
        plaintext: payload,
      });
    const frame = (n: number, ciphertext = mk(n)) => ({
      type: "call_signal",
      kind: "ice",
      callId: activeId,
      from: bid,
      counter: n,
      sentAt: Date.now(),
      ciphertext,
    });
    await a.machine.handleFrame(frame(5));
    await a.machine.handleFrame(frame(5));
    await a.machine.handleFrame(frame(4));
    await a.machine.handleFrame(frame(9, "bad"));
    await a.machine.handleFrame(frame(9));
    expect(
      a.signals.filter((s) => (s as { kind: string }).kind === "ice"),
    ).toHaveLength(2);
    const [, incomingSide] = sides();
    const invite = forgedInvite(aid, callId, Date.now(), 3);
    await incomingSide.machine.handleFrame(invite);
    await incomingSide.machine.handleFrame(
      signalFrame(alice, aid, bob, bid, "cancel", callId, 3),
    );
    expect(incomingSide.machine.getState().phase).toBe("incoming");
    await incomingSide.machine.handleFrame(
      signalFrame(alice, aid, bob, bid, "cancel", callId, 4),
    );
    expect(incomingSide.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
  });
  it("ignores frames whose kind, counter, sentAt, sender or call id were changed", async () => {
    const [a, b] = sides();
    await a.machine.start(bid);
    await forward(a.frames[0]!, aid, b);
    b.machine.accept();
    const f = b.frames[0]!;
    for (const changed of [
      { kind: "end" },
      { counter: 2 },
      { sentAt: f.sentAt + 1 },
      { from: cid },
      { callId: "11111111111111111111111111111111" },
    ])
      await a.machine.handleFrame({
        type: "call_signal",
        kind: f.kind,
        callId: f.callId,
        from: bid,
        counter: f.counter,
        sentAt: f.sentAt,
        ciphertext: f.ciphertext,
        ...changed,
      });
    expect(a.machine.getState().phase).toBe("outgoing");
    await forward(f, bid, a);
    expect(a.machine.getState().phase).toBe("connecting");
  });
  it("ignores frames of another user for the current call id", async () => {
    const [a] = sides();
    await a.machine.start(bid);
    await a.machine.handleFrame({
      type: "call_signal",
      kind: "accept",
      callId,
      from: cid,
      counter: 0,
      sentAt: Date.now(),
      ciphertext: "x",
    });
    expect(a.machine.getState().phase).toBe("outgoing");
  });
  it("ignores an invite while another call is running or starting", async () => {
    for (const phase of [
      "outgoing",
      "incoming",
      "connecting",
      "active",
    ] as const) {
      const { target } = await toPhase(phase);
      const recipientId = phase === "incoming" ? bid : aid;
      const recipientKeys = recipientId === bid ? bob : alice;
      const invite = signalFrame(
        carol,
        cid,
        recipientKeys,
        recipientId,
        "invite",
        "99999999999999999999999999999999",
        0,
      );
      const before = target.machine.getState();
      const framesBefore = target.frames.length;
      const signalsBefore = target.signals.length;
      const keyCallsBefore = target.getPeerKey.mock.calls.length;
      await target.machine.handleFrame(invite);
      expect(target.machine.getState()).toEqual(before);
      expect(target.frames).toHaveLength(framesBefore);
      expect(target.signals).toHaveLength(signalsBefore);
      expect(target.getPeerKey).toHaveBeenCalledTimes(keyCallsBefore);
    }

    const keyGate = deferred<Uint8Array>();
    const pendingSide = side(alice, aid, { [bid]: bob, [cid]: carol });
    pendingSide.getPeerKey.mockImplementationOnce(() => keyGate.promise);
    const starting = pendingSide.machine.start(bid);
    await pendingSide.machine.handleFrame(
      signalFrame(
        carol,
        cid,
        alice,
        aid,
        "invite",
        "33333333333333333333333333333333",
        0,
      ),
    );
    keyGate.resolve(bob.encryption.publicKey);
    expect(await starting).toEqual({ ok: true });
    expect(pendingSide.machine.getState().phase).toBe("outgoing");
    expect(pendingSide.signals).toHaveLength(0);

    const inviteGate = deferred<Uint8Array>();
    const racingSide = side(bob, bid, { [aid]: alice, [cid]: carol });
    racingSide.getPeerKey.mockImplementationOnce(() => inviteGate.promise);
    const incomingInvite = signalFrame(
      alice,
      aid,
      bob,
      bid,
      "invite",
      "44444444444444444444444444444444",
      0,
    );
    const handling = racingSide.machine.handleFrame(incomingInvite);
    const started = await racingSide.machine.start(cid);
    expect(started).toEqual({ ok: true });
    inviteGate.resolve(alice.encryption.publicKey);
    await handling;
    expect(racingSide.machine.getState().phase).toBe("outgoing");
    expect(racingSide.signals).toHaveLength(0);

    const startGate = deferred<Uint8Array>();
    const concurrent = side(alice, aid, { [bid]: bob });
    concurrent.getPeerKey.mockImplementationOnce(() => startGate.promise);
    const firstStart = concurrent.machine.start(bid);
    expect(await concurrent.machine.start(bid)).toEqual({
      ok: false,
      error: "already_in_call",
    });
    startGate.resolve(bob.encryption.publicKey);
    expect(await firstStart).toEqual({ ok: true });
    expect(concurrent.machine.getState().phase).toBe("outgoing");
  });
  it("does not fetch the peer key for invalid, old, replayed or unwanted invites", async () => {
    const [, b] = sides();
    await b.machine.handleFrame({ ...forgedInvite(), callId: "BAD" });
    await b.machine.handleFrame(forgedInvite(aid, callId, Date.now() - 60_001));
    await b.machine.handleFrame(forgedInvite(bid));
    expect(b.getPeerKey).not.toHaveBeenCalled();
    await b.machine.handleFrame(forgedInvite());
    expect(b.getPeerKey).toHaveBeenCalledTimes(1);
    await b.machine.handleFrame({ type: "call_taken", callId });
    b.machine.dismiss();
    const afterDismiss = b.getPeerKey.mock.calls.length;
    await b.machine.handleFrame(forgedInvite());
    expect(b.getPeerKey).toHaveBeenCalledTimes(afterDismiss);

    const [outgoing] = sides();
    await outgoing.machine.start(bid);
    const beforeBusyInvite = outgoing.getPeerKey.mock.calls.length;
    await outgoing.machine.handleFrame(
      signalFrame(
        carol,
        cid,
        alice,
        aid,
        "invite",
        "55555555555555555555555555555555",
        0,
      ),
    );
    expect(outgoing.machine.getState().phase).toBe("outgoing");
    expect(outgoing.getPeerKey).toHaveBeenCalledTimes(beforeBusyInvite);
  });
  it("ignores an invite when the peer key cannot be loaded and accepts a valid retry", async () => {
    const [, b] = sides();
    b.getPeerKey.mockRejectedValueOnce(Error());
    const f = forgedInvite();
    await b.machine.handleFrame(f);
    expect(b.machine.getState().phase).toBe("idle");
    b.getPeerKey.mockResolvedValue(alice.encryption.publicKey);
    await b.machine.handleFrame(f);
    expect(b.machine.getState().phase).toBe("incoming");
  });
  it("ignores malformed call frames without throwing", async () => {
    const [outgoing] = sides();
    await outgoing.machine.start(bid);
    const activeState = outgoing.machine.getState();
    const activeId = (activeState as { callId: string }).callId;
    const valid = signalFrame(
      carol,
      cid,
      alice,
      aid,
      "invite",
      "77777777777777777777777777777777",
      0,
    );
    const badSignals = [
      null,
      1,
      "x",
      {},
      { ...valid, kind: "unsupported" },
      { ...valid, callId: "a".repeat(31) },
      { ...valid, callId: "a".repeat(33) },
      { ...valid, callId: "A".repeat(32) },
      { ...valid, callId: 7 },
      { ...valid, from: "a".repeat(63) },
      { ...valid, from: 7 },
      { ...valid, counter: -1 },
      { ...valid, counter: 1.5 },
      { ...valid, counter: "1" },
      { ...valid, counter: Number.MAX_SAFE_INTEGER + 1 },
      { ...valid, sentAt: "1" },
      { ...valid, sentAt: -1 },
      { ...valid, ciphertext: "" },
      { ...valid, ciphertext: 7 },
      { ...valid, ciphertext: "A".repeat(CALL_SIGNAL_MAX_LENGTH + 1) },
    ];
    const malformedServices = [
      { type: "call_failed", callId: "bad", code: "busy" },
      { type: "call_failed", callId: activeId, code: 7 },
      { type: "call_taken", callId: "bad" },
      { type: "call_ended", callId: "bad", reason: "timeout" },
      { type: "call_ended", callId: activeId, reason: 7 },
    ];
    const idle = side(alice, aid, { [cid]: carol });
    const frames = [...badSignals, ...malformedServices];
    for (const machine of [idle.machine, outgoing.machine]) {
      const before = machine.getState();
      const sentBefore =
        machine === outgoing.machine
          ? outgoing.frames.length
          : idle.frames.length;
      for (const frame of frames)
        await expect(machine.handleFrame(frame)).resolves.toBeUndefined();
      expect(machine.getState()).toEqual(before);
      expect(
        machine === outgoing.machine ? outgoing.frames : idle.frames,
      ).toHaveLength(sentBefore);
    }
    expect(idle.machine.getState()).toEqual({ phase: "idle" });
  });
  it("ignores frame kinds that do not fit the current phase", async () => {
    const kinds: Record<Phase, CallSignalKind[]> = {
      outgoing: ["ice", "end", "cancel"],
      incoming: ["accept", "reject", "end", "ice"],
      connecting: ["accept", "reject", "cancel"],
      active: ["accept", "reject", "cancel"],
    };
    const allowed: Record<Phase, CallSignalKind> = {
      outgoing: "accept",
      incoming: "cancel",
      connecting: "ice",
      active: "ice",
    };
    for (const phase of [
      "outgoing",
      "incoming",
      "connecting",
      "active",
    ] as const) {
      const { target, callId: activeId } = await toPhase(phase);
      const senderKeys = phase === "incoming" ? alice : bob;
      const senderId = phase === "incoming" ? aid : bid;
      const recipientKeys = phase === "incoming" ? bob : alice;
      const recipientId = phase === "incoming" ? bid : aid;
      const before = target.machine.getState();
      const signalCount = target.signals.length;
      for (const kind of kinds[phase])
        await target.machine.handleFrame(
          signalFrame(
            senderKeys,
            senderId,
            recipientKeys,
            recipientId,
            kind,
            activeId,
            5,
          ),
        );
      expect(target.machine.getState()).toEqual(before);
      expect(target.signals).toHaveLength(signalCount);
      await target.machine.handleFrame(
        signalFrame(
          senderKeys,
          senderId,
          recipientKeys,
          recipientId,
          allowed[phase],
          activeId,
          5,
        ),
      );
      expect(target.machine.getState()).toMatchObject(
        phase === "outgoing"
          ? { phase: "connecting" }
          : phase === "incoming"
            ? { phase: "ended", reason: "cancelled" }
            : { phase: "active" === phase ? "active" : "connecting" },
      );
      expect(target.signals).toHaveLength(signalCount + 1);
    }
  });
  it("returns errors from start without changing the state", async () => {
    const [a] = sides();
    expect(CALL_SIGNAL_MAX_PLAINTEXT_BYTES).toBe(11264);
    const bad = new CallMachine({
      selfId: aid,
      encryptionPrivateKey: alice.encryption.privateKey,
      getPeerKey: async () => {
        throw Error();
      },
      sendFrame: () => true,
    });
    expect(await bad.start(bid)).toEqual({ ok: false, error: "bad_peer_key" });
    expect(
      await a.machine.start(
        bid,
        new Uint8Array(CALL_SIGNAL_MAX_PLAINTEXT_BYTES + 1),
      ),
    ).toEqual({ ok: false, error: "too_large" });
    const offline = side(alice, aid, { [bid]: bob }, { send: false });
    expect(await offline.machine.start(bid)).toEqual({
      ok: false,
      error: "not_connected",
    });
    expect(offline.machine.getState()).toEqual({ phase: "idle" });
    expect(offline.frames).toHaveLength(0);
    for (const phase of [
      "outgoing",
      "incoming",
      "connecting",
      "active",
    ] as const) {
      const { target } = await toPhase(phase);
      const before = target.machine.getState();
      const framesBefore = target.frames.length;
      expect(await target.machine.start(bid)).toEqual({
        ok: false,
        error: "already_in_call",
      });
      expect(target.machine.getState()).toEqual(before);
      expect(target.frames).toHaveLength(framesBefore);
    }
    const ended = side(alice, aid, { [bid]: bob });
    await ended.machine.start(bid);
    const endedId = (ended.machine.getState() as { callId: string }).callId;
    await ended.machine.handleFrame({
      type: "call_failed",
      callId: endedId,
      code: "busy",
    });
    expect(ended.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "busy",
    });
    expect(await ended.machine.start(bid)).toEqual({ ok: true });
    expect(ended.machine.getState().phase).toBe("outgoing");

    for (const invalidate of ["dispose", "socketState"] as const) {
      const gate = deferred<Uint8Array>();
      const waiting = side(alice, aid, { [bid]: bob });
      waiting.getPeerKey.mockImplementationOnce(() => gate.promise);
      const pendingStart = waiting.machine.start(bid);
      if (invalidate === "dispose") waiting.machine.dispose();
      else waiting.machine.socketState(false);
      gate.resolve(bob.encryption.publicKey);
      expect(await pendingStart).toEqual({ ok: false, error: "not_connected" });
      expect(waiting.frames).toHaveLength(0);
    }
  });
  it("refuses accept, hang up and ice in the wrong phase and keeps ringing when accept cannot be sent", async () => {
    const [, b] = sides();
    expect(b.machine.accept()).toEqual({ ok: false, error: "wrong_state" });
    expect(b.machine.hangUp()).toBe(false);
    expect(b.machine.sendIce(payload)).toEqual({
      ok: false,
      error: "wrong_state",
    });
    expect(b.machine.markConnected()).toBe(false);
    await b.machine.handleFrame(forgedInvite());
    const controlled = side(bob, bid, { [aid]: alice }, { send: false });
    await controlled.machine.handleFrame(forgedInvite());
    expect(controlled.machine.accept()).toEqual({
      ok: false,
      error: "not_connected",
    });
    expect(controlled.machine.getState().phase).toBe("incoming");
    expect(controlled.frames).toHaveLength(0);
    controlled.ctl.send = true;
    expect(controlled.machine.accept()).toEqual({ ok: true });
    expect(controlled.frames.map((f) => [f.kind, f.counter])).toEqual([
      ["accept", 0],
    ]);
    controlled.ctl.send = false;
    expect(controlled.machine.sendIce(payload)).toEqual({
      ok: false,
      error: "not_connected",
    });
    expect(controlled.frames.map((f) => [f.kind, f.counter])).toEqual([
      ["accept", 0],
    ]);
    controlled.ctl.send = true;
    expect(controlled.machine.sendIce(payload)).toEqual({ ok: true });
    expect(controlled.frames.map((f) => [f.kind, f.counter])).toEqual([
      ["accept", 0],
      ["ice", 1],
    ]);
    controlled.machine.socketState(false);
    expect(controlled.machine.getState().phase).toBe("ended");
    expect(controlled.machine.hangUp()).toBe(false);
  });
  it("ends incoming, outgoing and connecting calls on socket loss and pauses active calls", async () => {
    for (const phase of [
      "outgoing",
      "incoming",
      "connecting",
      "active",
    ] as const) {
      const { target } = await toPhase(phase);
      target.ctl.send = false;
      const sent = target.frames.length;
      target.machine.socketState(false);
      if (phase === "active")
        expect(target.machine.getState()).toMatchObject({
          phase: "active",
          reconnecting: true,
        });
      else
        expect(target.machine.getState()).toMatchObject({
          phase: "ended",
          reason: "connection_lost",
        });
      expect(target.frames).toHaveLength(sent);
      vi.advanceTimersByTime(60_000);
      if (phase === "active")
        expect(target.machine.getState()).toMatchObject({
          phase: "ended",
          reason: "connection_lost",
        });
      expect(target.frames).toHaveLength(sent);
    }
    const idle = side(alice, aid, { [bid]: bob });
    const idleState = idle.machine.getState();
    idle.machine.socketState(false);
    expect(idle.machine.getState()).toEqual(idleState);
    const ended = side(alice, aid, { [bid]: bob });
    await ended.machine.start(bid);
    const id = (ended.machine.getState() as { callId: string }).callId;
    await ended.machine.handleFrame({
      type: "call_failed",
      callId: id,
      code: "busy",
    });
    const endedState = ended.machine.getState();
    ended.machine.socketState(false);
    expect(ended.machine.getState()).toEqual(endedState);
  });
  it("dispose clears timers and the running call and the machine stays usable", async () => {
    const [a, b] = sides();
    await a.machine.start(bid);
    const sentBeforeDispose = a.frames.length;
    a.machine.dispose();
    expect(a.machine.getState().phase).toBe("idle");
    vi.advanceTimersByTime(60_000);
    expect(a.frames).toHaveLength(sentBeforeDispose);
    await a.machine.start(bid);
    expect(a.machine.getState().phase).toBe("outgoing");
    a.machine.dismiss();
    expect(a.machine.getState().phase).toBe("outgoing");
    await b.machine.handleFrame(forgedInvite());
    expect(b.machine.getState().phase).toBe("incoming");
  });
  it("remembers at most 500 call ids", async () => {
    const [, b] = sides();
    for (let i = 0; i <= CALL_SEEN_LIMIT; i++) {
      const id = i.toString(16).padStart(32, "0");
      await b.machine.handleFrame(
        signalFrame(alice, aid, bob, bid, "invite", id, 0),
      );
      expect(b.machine.getState()).toMatchObject({
        phase: "incoming",
        callId: id,
      });
      await b.machine.handleFrame({ type: "call_taken", callId: id });
      expect(b.machine.getState()).toMatchObject({
        phase: "ended",
        callId: id,
        reason: "taken_elsewhere",
      });
      b.machine.dismiss();
    }
    const oldest = "0".repeat(32);
    await b.machine.handleFrame(
      signalFrame(alice, aid, bob, bid, "invite", oldest, 0),
    );
    expect(b.machine.getState()).toMatchObject({
      phase: "incoming",
      callId: oldest,
    });
    await b.machine.handleFrame({ type: "call_taken", callId: oldest });
    b.machine.dismiss();
    const newest = CALL_SEEN_LIMIT.toString(16).padStart(32, "0");
    await b.machine.handleFrame(
      signalFrame(alice, aid, bob, bid, "invite", newest, 0),
    );
    expect(b.machine.getState()).toEqual({ phase: "idle" });
  }, 15_000);
});
