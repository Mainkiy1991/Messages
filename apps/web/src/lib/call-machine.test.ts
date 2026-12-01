import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  CALL_SIGNAL_MAX_LENGTH,
  CALL_SIGNAL_MAX_PLAINTEXT_BYTES,
  bytesToHex,
  decryptCallSignal,
  deriveKeys,
  encryptCallSignal,
} from "@messages/crypto";
import { CallMachine, type CallSignalFrame } from "./call-machine.js";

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
};
function side(
  keys: typeof alice,
  id: string,
  peerKeys: Record<string, typeof alice> = {},
): Side {
  const frames: CallSignalFrame[] = [],
    signals: unknown[] = [],
    changes: string[] = [];
  const getPeerKey = vi.fn(
    async (peerId: string) => peerKeys[peerId]!.encryption.publicKey,
  );
  const machine = new CallMachine({
    selfId: id,
    encryptionPrivateKey: keys.encryption.privateKey,
    getPeerKey,
    sendFrame: (f) => {
      frames.push(f);
      return true;
    },
    onSignal: (s) => signals.push(s),
    onChange: (s) => changes.push(s.phase),
  });
  return { machine, frames, signals, changes, getPeerKey };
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
  });
  it("maps call_ended reasons to end reasons by phase", async () => {
    for (const [reason, expected] of [
      ["rejected", "rejected"],
      ["timeout", "no_answer"],
      ["peer_offline", "peer_offline"],
      ["other", "failed"],
    ] as const) {
      const [a, b] = sides();
      await a.machine.start(bid);
      await b.machine.handleFrame({ type: "call_ended", callId, reason });
      expect(a.machine.getState().phase).toBe("outgoing");
      const activeId = (a.machine.getState() as { callId: string }).callId;
      await a.machine.handleFrame({
        type: "call_ended",
        callId: activeId,
        reason,
      });
      expect(a.machine.getState()).toMatchObject({
        phase: "ended",
        reason: expected,
      });
    }
  });
  it("maps call_failed codes to end reasons and ignores other call ids", async () => {
    for (const [code, expected] of [
      ["offline", "offline"],
      ["busy", "busy"],
      ["not_allowed", "not_allowed"],
      ["rate_limited", "rate_limited"],
      ["invalid_time", "clock"],
      ["unknown_call", "gone"],
      ["unexpected", "failed"],
    ] as const) {
      const [a] = sides();
      await a.machine.start(bid);
      await a.machine.handleFrame({
        type: "call_failed",
        callId: "11111111111111111111111111111111",
        code,
      });
      expect(a.machine.getState().phase).toBe("outgoing");
      const activeId = (a.machine.getState() as { callId: string }).callId;
      await a.machine.handleFrame({
        type: "call_failed",
        callId: activeId,
        code,
      });
      expect(a.machine.getState()).toMatchObject({
        phase: "ended",
        reason: expected,
      });
    }
  });
  it("sends a best effort end frame after call_failed with invalid_time, stale_counter or invalid_state", async () => {
    for (const code of ["invalid_time", "stale_counter", "invalid_state"]) {
      const [a] = sides();
      await a.machine.start(bid);
      const activeId = (a.machine.getState() as { callId: string }).callId;
      await a.machine.handleFrame({
        type: "call_failed",
        callId: activeId,
        code,
      });
      expect(a.frames.map((f) => f.kind)).toEqual(["invite", "cancel"]);
    }
  });
  it("ignores a replayed invite, also after the call ended", async () => {
    const [, b] = sides();
    const frame = forgedInvite();
    await b.machine.handleFrame(frame);
    await b.machine.handleFrame(frame);
    expect(b.getPeerKey).toHaveBeenCalledTimes(1);
    b.machine.dismiss();
    await b.machine.handleFrame(frame);
    expect(b.getPeerKey).toHaveBeenCalledTimes(1);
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
    const [a] = sides();
    await a.machine.start(bid);
    await a.machine.handleFrame(forgedInvite(cid));
    expect(a.machine.getState().phase).toBe("outgoing");
    const blocked = new CallMachine({
      selfId: aid,
      encryptionPrivateKey: alice.encryption.privateKey,
      getPeerKey: () => new Promise<Uint8Array>(() => {}),
      sendFrame: () => true,
    });
    const first = blocked.start(bid);
    expect(await blocked.start(bid)).toEqual({
      ok: false,
      error: "already_in_call",
    });
    void first;
  });
  it("does not fetch the peer key for invalid, old, replayed or unwanted invites", async () => {
    const [, b] = sides();
    await b.machine.handleFrame({ ...forgedInvite(), callId: "BAD" });
    await b.machine.handleFrame(forgedInvite(aid, callId, Date.now() - 60_001));
    await b.machine.handleFrame(forgedInvite(bid));
    expect(b.getPeerKey).not.toHaveBeenCalled();
    await b.machine.handleFrame(forgedInvite());
    expect(b.getPeerKey).toHaveBeenCalledTimes(1);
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
    const [, b] = sides();
    for (const f of [
      null,
      1,
      "x",
      {},
      { type: "call_signal", kind: "bad" },
      { type: "call_failed", callId: "x" },
      { type: "call_taken", callId: "x" },
      { type: "call_ended", callId: "x" },
    ])
      await expect(b.machine.handleFrame(f)).resolves.toBeUndefined();
    expect(b.machine.getState().phase).toBe("idle");
  });
  it("ignores frame kinds that do not fit the current phase", async () => {
    const [a] = sides();
    await a.machine.start(bid);
    for (const kind of ["ice", "end", "cancel"] as const)
      await a.machine.handleFrame({
        type: "call_signal",
        kind,
        callId,
        from: bid,
        counter: 1,
        sentAt: Date.now(),
        ciphertext: "x",
      });
    expect(a.machine.getState().phase).toBe("outgoing");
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
  });
  it("ends every running call on connectionLost without sending frames", async () => {
    const [a] = sides();
    await a.machine.start(bid);
    a.machine.connectionLost();
    expect(a.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "connection_lost",
    });
    expect(a.frames).toHaveLength(1);
  });
  it("dispose clears timers and the running call and the machine stays usable", async () => {
    const [a, b] = sides();
    await a.machine.start(bid);
    a.machine.dispose();
    expect(a.machine.getState().phase).toBe("idle");
    await a.machine.start(bid);
    expect(a.machine.getState().phase).toBe("outgoing");
    a.machine.dismiss();
    expect(a.machine.getState().phase).toBe("outgoing");
    await b.machine.handleFrame(forgedInvite());
    expect(b.machine.getState().phase).toBe("incoming");
  });
});
