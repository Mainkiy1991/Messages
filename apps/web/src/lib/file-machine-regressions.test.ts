import { afterEach, describe, expect, it, vi } from "vitest";
import { bytesToHex, deriveKeys } from "@messages/crypto";
import { FileMachine, type FileSignalFrame } from "./file-machine.js";

const alice = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);
const bob = deriveKeys(
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
);
const aid = bytesToHex(alice.identity.publicKey),
  bid = bytesToHex(bob.identity.publicKey);
const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

class TestChannel {
  label = "file";
  readyState = "connecting";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onbufferedamountlow: (() => void) | null = null;
  peer: TestChannel | null = null;
  readonly close = vi.fn(() => {
    this.readyState = "closed";
  });
  readonly sent: ArrayBuffer[] = [];
  readonly sentControls: string[] = [];
  bufferedRace = false;
  dropData = false;
  send(data: string | ArrayBuffer): void {
    if (this.readyState !== "open") throw new Error("channel is not open");
    if (data instanceof ArrayBuffer) {
      this.sent.push(data.slice(0));
      if (this.bufferedRace && this.sent.length === 1) {
        this.bufferedAmount = 512 * 1024;
        setTimeout(() => {
          this.bufferedAmount = 0;
          this.onbufferedamountlow?.();
        }, 2);
      }
    } else this.sentControls.push(data);
    if (!(data instanceof ArrayBuffer && this.dropData))
      queueMicrotask(() => this.peer?.onmessage?.({ data } as MessageEvent));
  }
  open(): void {
    this.readyState = "open";
    this.onopen?.();
  }
}

class TestPeer {
  connectionState = "new";
  localDescription: RTCSessionDescriptionInit | null = null;
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((event: RTCDataChannelEvent) => void) | null = null;
  channel: TestChannel | null = null;
  other: TestPeer | null = null;
  constructor(
    readonly role: "sender" | "receiver",
    readonly pair: TestPair,
  ) {}
  createDataChannel(label: string): RTCDataChannel {
    this.channel = new TestChannel();
    this.channel.label = label;
    this.channel.bufferedRace = this.pair.bufferedRace;
    this.channel.dropData = this.pair.dropData;
    return this.channel as unknown as RTCDataChannel;
  }
  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: "offer", sdp: "offer" };
  }
  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: "answer", sdp: "answer" };
  }
  async setLocalDescription(
    description: RTCSessionDescriptionInit,
  ): Promise<void> {
    this.localDescription = description;
  }
  async setRemoteDescription(): Promise<void> {
    if (this.role !== "receiver" || !this.other?.channel || this.channel)
      return;
    const incoming = new TestChannel();
    incoming.bufferedRace = this.pair.bufferedRace;
    incoming.dropData = this.pair.dropData;
    incoming.peer = this.other.channel;
    this.other.channel.peer = incoming;
    this.channel = incoming;
    this.ondatachannel?.({
      channel: incoming,
    } as unknown as RTCDataChannelEvent);
    if (!this.pair.holdOpen)
      queueMicrotask(() => {
        this.other?.channel?.open();
        incoming.open();
      });
  }
  async addIceCandidate(): Promise<void> {}
  readonly close = vi.fn(() => {
    this.connectionState = "closed";
  });
}
type TestPair = {
  sender: TestPeer | null;
  receiver: TestPeer | null;
  bufferedRace: boolean;
  dropData: boolean;
  holdOpen: boolean;
};

function makePeers(
  pair: TestPair,
  role: "sender" | "receiver",
): () => RTCPeerConnection {
  return () => {
    const pc = new TestPeer(role, pair);
    if (role === "sender") {
      pair.sender = pc;
      if (pair.receiver) {
        pc.other = pair.receiver;
        pair.receiver.other = pc;
      }
    } else {
      pair.receiver = pc;
      if (pair.sender) {
        pc.other = pair.sender;
        pair.sender.other = pc;
      }
    }
    const original = pc.createDataChannel.bind(pc);
    pc.createDataChannel = (label: string) => {
      const channel = original(label) as unknown as TestChannel;
      channel.bufferedRace = pair.bufferedRace;
      return channel as unknown as RTCDataChannel;
    };
    return pc as unknown as RTCPeerConnection;
  };
}

function linkedMachines(
  options: {
    bufferedRace?: boolean;
    sendCandidate?: boolean;
    dropData?: boolean;
    holdOpen?: boolean;
  } = {},
) {
  let pair: TestPair = {
    sender: null,
    receiver: null,
    bufferedRace: options.bufferedRace ?? false,
    dropData: options.dropData ?? false,
    holdOpen: options.holdOpen ?? false,
  };
  let serialA = 0,
    serialB = 0;
  const outgoingA: FileSignalFrame[] = [],
    outgoingB: FileSignalFrame[] = [];
  const attemptsA: FileSignalFrame[] = [];
  const machines: { a?: FileMachine; b?: FileMachine } = {};
  const make = (
    self: typeof alice,
    selfId: string,
    peer: typeof alice,
    side: "a" | "b",
  ) =>
    new FileMachine({
      selfId,
      encryptionPrivateKey: self.encryption.privateKey,
      getPeerKey: async () => peer.encryption.publicKey,
      isCallActive: () => false,
      newCallId: () =>
        `${side === "a" ? (++serialA).toString(16) : (++serialB).toString(16)}`.padStart(
          32,
          "0",
        ),
      createPeerConnection: () =>
        makePeers(pair, side === "a" ? "sender" : "receiver")(),
      sendFrame: (frame) => {
        if (side === "a") attemptsA.push(frame);
        if (frame.kind === "signal" && options.sendCandidate === false) {
          if (frame.counter > 1) return false;
        }
        const out = side === "a" ? outgoingA : outgoingB;
        const target = side === "a" ? machines.b : machines.a;
        out.push(frame);
        queueMicrotask(
          () => void target?.handleFrame({ ...frame, from: selfId }),
        );
        return true;
      },
    });
  const machineA = make(alice, aid, bob, "a");
  machines.a = machineA;
  const machineB = make(bob, bid, alice, "b");
  machines.b = machineB;
  return {
    a: machineA,
    b: machineB,
    outgoingA,
    outgoingB,
    attemptsA,
    resetPair: (race = false) => {
      pair = {
        sender: null,
        receiver: null,
        bufferedRace: race,
        dropData: options.dropData ?? false,
        holdOpen: options.holdOpen ?? false,
      };
    },
    get pair() {
      return pair;
    },
  };
}

async function transferStart(
  h: ReturnType<typeof linkedMachines>,
  data = new Uint8Array([1, 2, 3]),
) {
  const file = new File([data], "payload.bin");
  expect(await h.a.offer(bid, file)).toBe(true);
  await settle();
  expect(h.b.accept()).toBe(true);
  await settle();
  return file;
}

afterEach(() => vi.useRealTimers());

describe("file transfer regressions", () => {
  it("sends 163840 distinct bytes exactly once through an early low-water event", async () => {
    const h = linkedMachines({ bufferedRace: true });
    const data = Uint8Array.from(
      { length: 163_840 },
      (_, i) => (i * 37 + (i >>> 3)) & 255,
    );
    let secondSliceCalls = 0;
    let lowFired = false;
    class DelayedFile extends File {
      override slice(start?: number, end?: number, type?: string): Blob {
        const blob = super.slice(start, end, type);
        if (start !== 16_384) return blob;
        secondSliceCalls++;
        return {
          arrayBuffer: () =>
            new Promise<ArrayBuffer>((resolve) => {
              if (!lowFired) {
                lowFired = true;
                h.pair.sender!.channel!.bufferedAmount = 0;
                h.pair.sender!.channel!.onbufferedamountlow?.();
              }
              setTimeout(() => void blob.arrayBuffer().then(resolve), 10);
            }),
        } as Blob;
      }
    }
    expect(await h.a.offer(bid, new DelayedFile([data], "payload.bin"))).toBe(
      true,
    );
    await settle();
    expect(h.b.accept()).toBe(true);
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 60));
    await settle();
    expect(lowFired).toBe(true);
    expect(secondSliceCalls).toBe(1);
    expect(h.a.getState()).toMatchObject({
      phase: "ended",
      reason: "completed",
    });
    expect(h.b.getState()).toMatchObject({
      phase: "ended",
      reason: "completed",
    });
    expect(h.pair.sender?.channel?.sent).toHaveLength(10);
    const received = new Uint8Array(await h.b.getReceivedFile()!.arrayBuffer());
    expect(received).toEqual(data);
    expect(h.outgoingB.some((frame) => frame.kind === "done")).toBe(true);
  });

  it("accepts cancel while the receiver is still incoming", async () => {
    const h = linkedMachines();
    expect(await h.a.offer(bid, new File([new Uint8Array([8])], "x"))).toBe(
      true,
    );
    await settle();
    expect(h.b.getState().phase).toBe("incoming");
    expect(h.a.cancel()).toBe(true);
    await settle();
    expect(h.b.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
  });

  it("leaves cancellation terminal and does not accept subsequent channel data", async () => {
    const h = linkedMachines({ dropData: true });
    await transferStart(h, new Uint8Array(32));
    await settle();
    expect(h.a.getState().phase).toBe("transferring");
    vi.useFakeTimers();
    expect(h.a.cancel()).toBe(true);
    await settle();
    expect(h.b.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
    h.pair.receiver?.channel?.onmessage?.({
      data: new Uint8Array(32).buffer,
    } as MessageEvent);
    expect(h.b.getReceivedFile()).toBeNull();
    expect(h.pair.receiver?.close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(h.b.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
    expect(h.b.getReceivedFile()).toBeNull();
  });

  it("can start a second send after completed without dismiss", async () => {
    const h = linkedMachines();
    await transferStart(h, new Uint8Array([1, 2, 3]));
    await settle();
    expect(h.a.getState()).toMatchObject({
      phase: "ended",
      reason: "completed",
    });
    h.b.dismiss();
    h.resetPair();
    expect(
      await h.a.offer(bid, new File([new Uint8Array([4, 5, 6])], "second")),
    ).toBe(true);
    await settle();
    expect(h.b.accept()).toBe(true);
    await settle();
    await settle();
    expect(h.a.getState()).toMatchObject({
      phase: "ended",
      reason: "completed",
    });
    expect(h.pair.sender?.channel?.sent).toHaveLength(1);
  });

  it("returns to idle on accepted cancel and delays connection close", async () => {
    const h = linkedMachines({ holdOpen: true });
    await transferStart(h, new Uint8Array(32));
    expect(h.a.getState().phase).toBe("accepted");
    const channel = h.pair.sender!.channel!;
    vi.useFakeTimers();
    expect(h.a.cancel()).toBe(true);
    expect(h.a.getState()).toEqual({ phase: "idle" });
    expect(channel.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(channel.close).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(h.b.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
  });

  it("cancels from the receiver in accepted and remains cancelled for 65 seconds", async () => {
    vi.useFakeTimers();
    const h = linkedMachines({ holdOpen: true });
    await transferStart(h, new Uint8Array(32));
    expect(h.b.cancel()).toBe(true);
    await settle();
    expect(h.b.getState()).toEqual({ phase: "idle" });
    expect(h.a.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
    await vi.advanceTimersByTimeAsync(65_000);
    expect(h.a.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
  });

  it("cancels from the receiver during transfer and remains cancelled for 65 seconds", async () => {
    vi.useFakeTimers();
    const h = linkedMachines({ dropData: true });
    await transferStart(h, new Uint8Array(32));
    expect(h.b.getState().phase).toBe("transferring");
    const channel = h.pair.receiver!.channel!;
    expect(h.b.cancel()).toBe(true);
    expect(h.b.getState()).toEqual({ phase: "idle" });
    expect(channel.close).not.toHaveBeenCalled();
    channel.onmessage?.({ data: new Uint8Array(32).buffer } as MessageEvent);
    expect(channel.sentControls).not.toContain("ok");
    expect(h.b.getReceivedFile()).toBeNull();
    await settle();
    expect(h.a.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
    await vi.advanceTimersByTimeAsync(65_000);
    expect(channel.close).toHaveBeenCalledOnce();
    expect(h.a.getState()).toMatchObject({
      phase: "ended",
      reason: "cancelled",
    });
  });

  it("disposes a delayed close immediately", async () => {
    const h = linkedMachines({ holdOpen: true });
    await transferStart(h, new Uint8Array(32));
    const channel = h.pair.sender!.channel!;
    vi.useFakeTimers();
    expect(h.a.cancel()).toBe(true);
    expect(channel.close).not.toHaveBeenCalled();
    h.a.dispose();
    expect(channel.close).toHaveBeenCalledOnce();
  });

  it("times out without a channel on both peers", async () => {
    vi.useFakeTimers();
    const h = linkedMachines({ holdOpen: true });
    await transferStart(h, new Uint8Array(32));
    expect(h.a.getState().phase).toBe("accepted");
    expect(h.b.getState().phase).toBe("accepted");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.a.getState()).toMatchObject({
      phase: "ended",
      reason: "no_connection",
    });
    expect(h.b.getState()).toMatchObject({
      phase: "ended",
      reason: "no_connection",
    });
  });

  it("fails both peers after 30 seconds without transfer movement", async () => {
    vi.useFakeTimers();
    const h = linkedMachines({ dropData: true });
    await transferStart(h, new Uint8Array(32));
    expect(h.a.getState().phase).toBe("transferring");
    expect(h.b.getState().phase).toBe("transferring");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.a.getState()).toMatchObject({ phase: "ended", reason: "failed" });
    expect(h.b.getState()).toMatchObject({ phase: "ended", reason: "failed" });
  });

  it("ignores server closure frames after transfer opens but closes accepted transfers", async () => {
    const h = linkedMachines({ dropData: true });
    await transferStart(h, new Uint8Array(32));
    const id = (h.a.getState() as { transferId: string }).transferId;
    await h.a.handleFrame({
      type: "file_closed",
      transferId: id,
      reason: "disconnected",
    });
    await h.a.handleFrame({
      type: "file_failed",
      transferId: id,
      code: "offline",
    });
    expect(h.a.getState().phase).toBe("transferring");
    h.a.dispose();
    h.b.dispose();

    const accepted = linkedMachines({ holdOpen: true });
    await transferStart(accepted, new Uint8Array(32));
    const acceptedId = (accepted.a.getState() as { transferId: string })
      .transferId;
    await accepted.a.handleFrame({
      type: "file_closed",
      transferId: acceptedId,
      reason: "disconnected",
    });
    expect(accepted.a.getState()).toMatchObject({
      phase: "ended",
      reason: "disconnected",
    });
  });

  it("ignores unsent ICE after open and skips empty candidates", async () => {
    const h = linkedMachines({ sendCandidate: false, dropData: true });
    await transferStart(h, new Uint8Array(64));
    await settle();
    h.pair.sender?.onicecandidate?.({
      candidate: {
        candidate: "candidate:late",
        sdpMid: "0",
        sdpMLineIndex: 0,
        toJSON: () => ({
          candidate: "candidate:late",
          sdpMid: "0",
          sdpMLineIndex: 0,
        }),
      },
    } as unknown as RTCPeerConnectionIceEvent);
    await settle();
    expect(h.b.getState().phase).toBe("transferring");
    const sentBeforeEmptyCandidate = h.attemptsA.length;
    h.pair.sender?.onicecandidate?.({
      candidate: {
        candidate: "",
        sdpMid: null,
        sdpMLineIndex: null,
        toJSON: () => ({ candidate: "", sdpMid: null, sdpMLineIndex: null }),
      },
    } as unknown as RTCPeerConnectionIceEvent);
    await settle();
    expect(h.attemptsA).toHaveLength(sentBeforeEmptyCandidate);
  });

  it("does not retain received bytes after dispose", async () => {
    const h = linkedMachines();
    await transferStart(h, new Uint8Array([9]));
    await settle();
    expect(h.b.getReceivedFile()).not.toBeNull();
    expect(
      await h.a.offer(bid, new File([new Uint8Array([2])], "second")),
    ).toBe(true);
    await settle();
    expect(h.b.getState()).toMatchObject({
      phase: "ended",
      reason: "completed",
    });
    h.b.dispose();
    expect(h.b.getReceivedFile()).toBeNull();
  });
});
