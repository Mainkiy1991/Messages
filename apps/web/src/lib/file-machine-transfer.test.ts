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

function createMachine(
  keys: typeof alice,
  id: string,
  peer: typeof alice,
  makePc?: () => RTCPeerConnection,
) {
  const frames: FileSignalFrame[] = [];
  const machine = new FileMachine({
    selfId: id,
    encryptionPrivateKey: keys.encryption.privateKey,
    getPeerKey: async () => peer.encryption.publicKey,
    sendFrame: (frame) => {
      frames.push(frame);
      return true;
    },
    isCallActive: () => false,
    newCallId: () => "0123456789abcdef0123456789abcdef",
    createPeerConnection: makePc,
  });
  return { machine, frames };
}

function encryptedFrame(
  kind: FileSignalKind,
  sender: typeof alice,
  recipient: typeof alice,
  senderId: string,
  recipientId: string,
  plaintext: Parameters<typeof encodeFileEnvelope>[0],
  counter = 0,
) {
  const transferId = "0123456789abcdef0123456789abcdef",
    sentAt = Date.now();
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
      plaintext: encodeFileEnvelope(plaintext),
    }),
  };
}

describe("FileMachine transfer integration", () => {
  it("creates a peer only after accept, protects an unsaved receive, then accepts another offer after dismiss", async () => {
    const channel = {
      label: "file",
      readyState: "connecting",
      bufferedAmount: 0,
      bufferedAmountLowThreshold: 0,
      binaryType: "blob",
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      onbufferedamountlow: null,
      send: vi.fn(),
      close: vi.fn(),
    } as unknown as RTCDataChannel;
    let pc!: Record<string, unknown>;
    const makePc = vi.fn(() => {
      pc = {
        connectionState: "new",
        onicecandidate: null,
        onconnectionstatechange: null,
        ondatachannel: null,
        localDescription: null,
        createDataChannel: () => channel,
        createOffer: async () => ({ type: "offer", sdp: "offer" }),
        createAnswer: async () => ({ type: "answer", sdp: "answer" }),
        setLocalDescription: async (d: RTCSessionDescriptionInit) => {
          pc.localDescription = d;
        },
        setRemoteDescription: async () => {},
        addIceCandidate: async () => {},
        close: vi.fn(),
      };
      return pc as unknown as RTCPeerConnection;
    });
    const receiver = createMachine(alice, aid, bob, makePc);
    await receiver.machine.handleFrame(
      encryptedFrame("offer", bob, alice, bid, aid, {
        v: 1,
        type: "offer",
        name: "x",
        size: 2,
      }),
    );
    expect(makePc).not.toHaveBeenCalled();
    expect(receiver.machine.accept()).toBe(true);
    expect(makePc).toHaveBeenCalledOnce();
    (pc.ondatachannel as ((event: RTCDataChannelEvent) => void) | null)?.({
      channel,
    } as RTCDataChannelEvent);
    (channel as unknown as { readyState: string }).readyState = "open";
    (channel.onopen as (() => void) | null)?.();
    receiver.machine.socketState(false);
    expect(receiver.machine.getState().phase).toBe("transferring");
    (channel.onmessage as ((event: MessageEvent) => void) | null)?.({
      data: new Uint8Array([4, 5]).buffer,
    } as MessageEvent);
    expect(receiver.machine.getState()).toMatchObject({
      phase: "ended",
      reason: "completed",
    });
    expect([
      ...new Uint8Array(
        await receiver.machine.getReceivedFile()!.arrayBuffer(),
      ),
    ]).toEqual([4, 5]);
    expect(await receiver.machine.offer(bid, { name: "next", size: 1 })).toBe(
      false,
    );
    receiver.machine.dismiss();
    expect(await receiver.machine.offer(bid, { name: "next", size: 1 })).toBe(
      true,
    );
    receiver.machine.dispose();
  });

  it("does not create the sender peer before the encrypted accept frame", async () => {
    vi.useFakeTimers();
    let channel!: RTCDataChannel;
    const makePc = vi.fn(
      () =>
        ({
          connectionState: "new",
          onicecandidate: null,
          onconnectionstatechange: null,
          ondatachannel: null,
          createDataChannel: () =>
            (channel = {
              label: "file",
              readyState: "connecting",
              bufferedAmount: 0,
              bufferedAmountLowThreshold: 0,
              binaryType: "blob",
              onopen: null,
              onmessage: null,
              onerror: null,
              onclose: null,
              onbufferedamountlow: null,
              send: vi.fn(),
              close: vi.fn(),
            } as unknown as RTCDataChannel),
          createOffer: async () => ({ type: "offer", sdp: "offer" }),
          setLocalDescription: async () => {},
          setRemoteDescription: async () => {},
          addIceCandidate: async () => {},
          close: vi.fn(),
        }) as unknown as RTCPeerConnection,
    );
    const sender = createMachine(alice, aid, bob, makePc);
    expect(
      await sender.machine.offer(bid, new File([new Uint8Array([1])], "x")),
    ).toBe(true);
    expect(makePc).not.toHaveBeenCalled();
    const state = sender.machine.getState();
    if (state.phase !== "offering") throw new Error("Expected offering");
    await sender.machine.handleFrame(
      encryptedFrame("accept", bob, alice, bid, aid, { v: 1, type: "accept" }),
    );
    expect(makePc).toHaveBeenCalledOnce();
    (channel as unknown as { readyState: string }).readyState = "open";
    (channel.onopen as (() => void) | null)?.();
    expect(sender.machine.cancel()).toBe(true);
    expect(channel.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(channel.close).toHaveBeenCalledOnce();
    sender.machine.dispose();
    vi.useRealTimers();
  });
});
