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
function machine(keys: typeof alice, id: string, peer: typeof alice) {
  const frames: FileSignalFrame[] = [];
  const instance = new FileMachine({
    selfId: id,
    encryptionPrivateKey: keys.encryption.privateKey,
    getPeerKey: async () => peer.encryption.publicKey,
    sendFrame: (frame) => {
      frames.push(frame);
      return true;
    },
    isCallActive: () => false,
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
