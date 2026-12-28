import { describe, expect, it, vi } from "vitest";
import {
  bytesToHex,
  deriveKeys,
  encryptFileSignal,
  type FileSignalKind,
} from "@messages/crypto";
import { encodeFileEnvelope } from "./file-envelope.js";
import { FileMachine, type FileSignalFrame } from "./file-machine.js";

const alice = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);
const bob = deriveKeys(
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
);
const aid = bytesToHex(alice.identity.publicKey),
  bid = bytesToHex(bob.identity.publicKey);
function machine(
  keys: typeof alice,
  id: string,
  peer: typeof alice,
  options: { callActive?: boolean; send?: boolean } = {},
) {
  const frames: FileSignalFrame[] = [];
  const instance = new FileMachine({
    selfId: id,
    encryptionPrivateKey: keys.encryption.privateKey,
    getPeerKey: async () => peer.encryption.publicKey,
    sendFrame: (frame) => {
      frames.push(frame);
      return options.send ?? true;
    },
    isCallActive: () => options.callActive ?? false,
    newCallId: () => "0123456789abcdef0123456789abcdef",
  });
  return { instance, frames };
}
async function forward(
  frame: FileSignalFrame,
  from: string,
  target: ReturnType<typeof machine>,
) {
  await target.instance.handleFrame({
    type: frame.type,
    kind: frame.kind,
    transferId: frame.transferId,
    from,
    counter: frame.counter,
    sentAt: frame.sentAt,
    ciphertext: frame.ciphertext,
  });
}
function incoming(
  kind: FileSignalKind,
  counter = 0,
  transferId = "0123456789abcdef0123456789abcdef",
  sender: typeof alice | typeof bob = bob,
  recipient: typeof alice | typeof bob = alice,
  sentAt = Date.now(),
) {
  const senderId = sender === alice ? aid : bid;
  const recipientId = recipient === alice ? aid : bid;
  return {
    type: "file_signal",
    kind,
    transferId,
    from: senderId,
    counter,
    sentAt,
    ciphertext: encryptFileSignal({
      senderEncryptionPrivateKey: sender.encryption.privateKey,
      recipientEncryptionPublicKey: recipient.encryption.publicKey,
      senderId,
      recipientId,
      kind,
      transferId,
      counter,
      sentAt,
      plaintext: encodeFileEnvelope(
        kind === "offer"
          ? { v: 1, type: "offer", name: "x.txt", size: 2 }
          : { v: 1, type: kind as "accept" | "reject" | "cancel" },
      ),
    }),
  };
}

describe("FileMachine", () => {
  it("negotiates offers between two encrypted peers", async () => {
    const a = machine(alice, aid, bob),
      b = machine(bob, bid, alice);
    expect(await a.instance.offer(bid, { name: "report.txt", size: 12 })).toBe(
      true,
    );
    await forward(a.frames[0]!, aid, b);
    expect(b.instance.getState()).toMatchObject({
      phase: "incoming",
      name: "report.txt",
      size: 12,
    });
    expect(b.instance.accept()).toBe(true);
    await forward(b.frames[0]!, bid, a);
    expect(a.instance.getState().phase).toBe("accepted");
    expect(a.frames[0]).toMatchObject({
      type: "file_signal",
      kind: "offer",
      to: bid,
    });
  });
  it("handles rejection and cancellation directions", async () => {
    const a = machine(alice, aid, bob),
      b = machine(bob, bid, alice);
    await a.instance.offer(bid, { name: "report.txt", size: 12 });
    await forward(a.frames[0]!, aid, b);
    expect(b.instance.reject()).toBe(true);
    await forward(b.frames[0]!, bid, a);
    expect(a.instance.getState()).toMatchObject({
      phase: "ended",
      reason: "rejected",
    });
    const c = machine(alice, aid, bob),
      d = machine(bob, bid, alice);
    await c.instance.offer(bid, { name: "report.txt", size: 12 });
    await forward(c.frames[0]!, aid, d);
    d.instance.accept();
    await forward(d.frames[0]!, bid, c);
    expect(d.instance.cancel()).toBe(true);
    await forward(d.frames[1]!, bid, c);
    expect(c.instance.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
  });
  it("offers another file after an ended transfer without dismissing", async () => {
    const f = machine(alice, aid, bob);
    expect(await f.instance.offer(bid, { name: "first.txt", size: 1 })).toBe(
      true,
    );
    const state = f.instance.getState();
    if (state.phase !== "offering") throw new Error();
    await f.instance.handleFrame({
      type: "file_failed",
      transferId: state.transferId,
      code: "offline",
    });
    expect(f.instance.getState().phase).toBe("ended");
    expect(await f.instance.offer(bid, { name: "second.txt", size: 2 })).toBe(
      true,
    );
    expect(f.instance.getState()).toMatchObject({
      phase: "offering",
      name: "second.txt",
    });
  });
  it("accepts a new incoming offer after ended without dismissing", async () => {
    const f = machine(alice, aid, bob);
    await f.instance.handleFrame(incoming("offer"));
    await f.instance.handleFrame({
      type: "file_closed",
      transferId: "0123456789abcdef0123456789abcdef",
      reason: "disconnected",
    });
    expect(f.instance.getState().phase).toBe("ended");
    await f.instance.handleFrame(
      incoming("offer", 0, "11111111111111111111111111111111"),
    );
    expect(f.instance.getState()).toMatchObject({
      phase: "incoming",
      transferId: "11111111111111111111111111111111",
    });
  });
  it("maps file_closed reasons and ignores a different transfer id", async () => {
    for (const reason of ["answered_elsewhere", "disconnected"] as const) {
      const f = machine(alice, aid, bob);
      await f.instance.offer(bid, { name: "x", size: 1 });
      const state = f.instance.getState();
      if (state.phase !== "offering") throw new Error();
      await f.instance.handleFrame({
        type: "file_closed",
        transferId: "11111111111111111111111111111111",
        reason,
      });
      expect(f.instance.getState().phase).toBe("offering");
      await f.instance.handleFrame({
        type: "file_closed",
        transferId: state.transferId,
        reason,
      });
      expect(f.instance.getState()).toMatchObject({ phase: "ended", reason });
    }
    const offering = machine(alice, aid, bob);
    await offering.instance.offer(bid, { name: "x", size: 1 });
    let state = offering.instance.getState();
    if (state.phase !== "offering") throw new Error();
    await offering.instance.handleFrame({
      type: "file_closed",
      transferId: state.transferId,
      reason: "timeout",
    });
    expect(offering.instance.getState()).toMatchObject({
      phase: "ended",
      reason: "no_answer",
    });
    const accepted = machine(alice, aid, bob);
    await accepted.instance.offer(bid, { name: "x", size: 1 });
    state = accepted.instance.getState();
    if (state.phase !== "offering") throw new Error();
    await accepted.instance.handleFrame(
      incoming("accept", 0, state.transferId),
    );
    await accepted.instance.handleFrame({
      type: "file_closed",
      transferId: state.transferId,
      reason: "timeout",
    });
    expect(accepted.instance.getState()).toMatchObject({
      phase: "ended",
      reason: "failed",
    });
  });
  it("maps file_failed not_found to failed", async () => {
    const f = machine(alice, aid, bob);
    await f.instance.offer(bid, { name: "x", size: 1 });
    const state = f.instance.getState();
    if (state.phase !== "offering") throw new Error();
    await f.instance.handleFrame({
      type: "file_failed",
      transferId: state.transferId,
      code: "not_found",
    });
    expect(f.instance.getState()).toMatchObject({
      phase: "ended",
      reason: "failed",
    });
  });
  it("cancels the sender transfer and ends the receiver as cancelled", async () => {
    const a = machine(alice, aid, bob),
      b = machine(bob, bid, alice);
    await a.instance.offer(bid, { name: "x", size: 1 });
    await forward(a.frames[0]!, aid, b);
    b.instance.accept();
    await forward(b.frames[0]!, bid, a);
    expect(a.instance.cancel()).toBe(true);
    await forward(a.frames[1]!, aid, b);
    expect(b.instance.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
  });
  it("rejects another offer while transferring and ignores another incoming offer", async () => {
    const f = machine(alice, aid, bob);
    await f.instance.offer(bid, { name: "x", size: 1 });
    const state = f.instance.getState();
    if (state.phase !== "offering") throw new Error();
    expect(await f.instance.offer(bid, { name: "second", size: 1 })).toBe(
      false,
    );
    await f.instance.handleFrame(
      incoming("offer", 0, "11111111111111111111111111111111"),
    );
    expect(f.instance.getState()).toEqual(state);
  });
  it("rejects an outgoing offer while a call is active", async () => {
    const f = machine(alice, aid, bob, { callActive: true });
    expect(await f.instance.offer(bid, { name: "x", size: 1 })).toBe(false);
    expect(f.instance.getState()).toEqual({ phase: "idle" });
  });
  it("stays idle when the outgoing offer frame cannot be sent", async () => {
    const f = machine(alice, aid, bob, { send: false });
    expect(await f.instance.offer(bid, { name: "x", size: 1 })).toBe(false);
    expect(f.instance.getState()).toEqual({ phase: "idle" });
  });
  it("ignores duplicate ids, stale counters, expired frames, calls and busy offers", async () => {
    const a = machine(alice, aid, bob),
      b = machine(bob, bid, alice);
    await b.instance.handleFrame(incoming("offer", 0, undefined, alice, bob));
    await b.instance.handleFrame(incoming("offer", 0, undefined, alice, bob));
    expect(b.instance.getState().phase).toBe("incoming");
    b.instance.reject();
    await b.instance.handleFrame(incoming("offer", 0, undefined, alice, bob));
    expect(b.instance.getState().phase).toBe("idle");
    expect(await a.instance.offer(bid, { name: "x", size: 1 })).toBe(true);
    await a.instance.handleFrame(incoming("accept", 0));
    expect(a.instance.getState().phase).toBe("accepted");
    const counterTarget = machine(bob, bid, alice);
    await counterTarget.instance.handleFrame(
      incoming("offer", 0, "11111111111111111111111111111111", alice, bob),
    );
    const stale = incoming(
      "cancel",
      0,
      "11111111111111111111111111111111",
      alice,
      bob,
    );
    await counterTarget.instance.handleFrame(stale);
    expect(counterTarget.instance.getState().phase).toBe("incoming");
    const expired = incoming(
      "offer",
      0,
      undefined,
      bob,
      alice,
      Date.now() - 61_000,
    );
    const c = machine(alice, aid, bob);
    await c.instance.handleFrame(expired);
    expect(c.instance.getState().phase).toBe("idle");
    const called = new FileMachine({
      selfId: aid,
      encryptionPrivateKey: alice.encryption.privateKey,
      getPeerKey: async () => bob.encryption.publicKey,
      sendFrame: () => true,
      isCallActive: () => true,
    });
    await called.handleFrame(incoming("offer"));
    expect(called.getState().phase).toBe("idle");
  });
  it("ends on close, failure, disconnect and timeout; rejects invalid offers", async () => {
    const f = machine(alice, aid, bob);
    expect(await f.instance.offer(aid, { name: "x", size: 1 })).toBe(false);
    expect(await f.instance.offer(bid, { name: "x", size: 0 })).toBe(false);
    expect(await f.instance.offer(bid, { name: "x", size: 1 })).toBe(true);
    const state = f.instance.getState();
    if (state.phase !== "offering") throw new Error();
    await f.instance.handleFrame({
      type: "file_failed",
      transferId: state.transferId,
      code: "offline",
    });
    expect(f.instance.getState()).toMatchObject({
      phase: "ended",
      reason: "offline",
    });
    f.instance.dismiss();
    expect(f.instance.getState().phase).toBe("idle");
    await f.instance.offer(bid, { name: "x", size: 1 });
    f.instance.socketState(false);
    expect(f.instance.getState()).toMatchObject({
      phase: "ended",
      reason: "disconnected",
    });
    const timers = vi.useFakeTimers();
    const t = machine(alice, aid, bob);
    await t.instance.offer(bid, { name: "x", size: 1 });
    await vi.advanceTimersByTimeAsync(65_000);
    expect(t.instance.getState()).toMatchObject({
      phase: "ended",
      reason: "no_answer",
    });
    timers.useRealTimers();
  });
});
