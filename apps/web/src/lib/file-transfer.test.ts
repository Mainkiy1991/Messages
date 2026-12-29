import { describe, expect, it, vi } from "vitest";
import { decodeFileEnvelope, encodeFileEnvelope } from "./file-envelope.js";

describe("file transfer envelopes", () => {
  it("accepts the exact done and signal shapes", () => {
    const values = [
      { v: 1, type: "done" },
      { v: 1, type: "signal", step: "description", sdp: "offer sdp" },
      {
        v: 1,
        type: "signal",
        step: "candidate",
        candidate: "candidate:1",
        sdpMid: null,
        sdpMLineIndex: 0,
      },
      { v: 1, type: "signal", step: "failed" },
    ] as const;
    for (const value of values)
      expect(decodeFileEnvelope(encodeFileEnvelope(value), value.type)).toEqual(
        value,
      );
  });

  it("rejects oversized, empty and extra signal fields", () => {
    const invalid = [
      '{"v":1,"type":"signal","step":"description","sdp":""}',
      `{"v":1,"type":"signal","step":"description","sdp":"${"x".repeat(8001)}"}`,
      '{"v":1,"type":"signal","step":"candidate","candidate":"","sdpMid":null,"sdpMLineIndex":0}',
      '{"v":1,"type":"signal","step":"failed","extra":true}',
    ];
    for (const json of invalid)
      expect(() =>
        decodeFileEnvelope(new TextEncoder().encode(json), "signal"),
      ).toThrow();
  });
});

describe("FileTransfer", () => {
  it("uses 16 KiB chunks and waits for the receiver acknowledgement", async () => {
    const { FileTransfer } = await import("./file-transfer.js");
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
    const makePc = () => {
      pc = {
        connectionState: "new",
        onicecandidate: null,
        onconnectionstatechange: null,
        ondatachannel: null,
        localDescription: null,
        createDataChannel: () => channel,
        createOffer: async () => ({ type: "offer", sdp: "offer" }),
        setLocalDescription: async (description: RTCSessionDescriptionInit) => {
          pc.localDescription = description;
        },
        setRemoteDescription: async () => {},
        addIceCandidate: async () => {},
        close: vi.fn(),
      };
      return pc as unknown as RTCPeerConnection;
    };
    const complete = vi.fn();
    const transfer = new FileTransfer({
      role: "sender",
      size: 20_000,
      source: new Blob([new Uint8Array(20_000)]),
      createPeerConnection: makePc,
      sendSignal: () => true,
      onOpen: () => {},
      onProgress: () => {},
      onComplete: complete,
      onFail: () => {},
    });
    await Promise.resolve();
    await Promise.resolve();
    (channel as unknown as { readyState: string }).readyState = "open";
    (channel.onopen as (() => void) | null)?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(channel.send).toHaveBeenCalledTimes(2);
    expect(
      (channel.send as ReturnType<typeof vi.fn>).mock.calls.map(
        ([chunk]) => (chunk as ArrayBuffer).byteLength,
      ),
    ).toEqual([16_384, 3_616]);
    expect(complete).not.toHaveBeenCalled();
    (channel.onmessage as ((event: MessageEvent) => void) | null)?.({
      data: "ok",
    } as MessageEvent);
    expect(complete).toHaveBeenCalledOnce();
    transfer.close();
  });

  it("pauses above the buffered amount limit and resumes below the low threshold", async () => {
    const { FileTransfer } = await import("./file-transfer.js");
    let sendCount = 0;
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
      send: vi.fn(() => {
        sendCount++;
        if (sendCount === 1)
          (channel as { bufferedAmount: number }).bufferedAmount =
            1024 * 1024 + 1;
      }),
      close: vi.fn(),
    } as unknown as RTCDataChannel;
    let pc!: Record<string, unknown>;
    const makePc = () => {
      pc = {
        connectionState: "new",
        onicecandidate: null,
        onconnectionstatechange: null,
        ondatachannel: null,
        localDescription: null,
        createDataChannel: () => channel,
        createOffer: async () => ({ type: "offer", sdp: "offer" }),
        setLocalDescription: async (d: RTCSessionDescriptionInit) => {
          pc.localDescription = d;
        },
        setRemoteDescription: async () => {},
        addIceCandidate: async () => {},
        close: vi.fn(),
      };
      return pc as unknown as RTCPeerConnection;
    };
    const transfer = new FileTransfer({
      role: "sender",
      size: 40_000,
      source: new Blob([new Uint8Array(40_000)]),
      createPeerConnection: makePc,
      sendSignal: () => true,
      onOpen: () => {},
      onProgress: () => {},
      onComplete: () => {},
      onFail: () => {},
    });
    await Promise.resolve();
    await Promise.resolve();
    (channel as unknown as { readyState: string }).readyState = "open";
    (channel.onopen as (() => void) | null)?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(channel.send).toHaveBeenCalledOnce();
    (channel as unknown as { bufferedAmount: number }).bufferedAmount = 0;
    (channel.onbufferedamountlow as (() => void) | null)?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(channel.send).toHaveBeenCalledTimes(3);
    transfer.close();
  });

  it("rejects a string or data larger than the advertised size", async () => {
    const { FileTransfer } = await import("./file-transfer.js");
    const failures: string[] = [];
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
    const makePc = () => {
      pc = {
        connectionState: "new",
        onicecandidate: null,
        onconnectionstatechange: null,
        ondatachannel: null,
        localDescription: null,
        createDataChannel: () => channel,
        createOffer: async () => ({ type: "offer", sdp: "offer" }),
        setLocalDescription: async (d: RTCSessionDescriptionInit) => {
          pc.localDescription = d;
        },
        setRemoteDescription: async () => {},
        addIceCandidate: async () => {},
        close: vi.fn(),
      };
      return pc as unknown as RTCPeerConnection;
    };
    const makeReceiver = () =>
      new FileTransfer({
        role: "receiver",
        size: 2,
        createPeerConnection: makePc,
        sendSignal: () => true,
        onOpen: () => {},
        onProgress: () => {},
        onComplete: () => {},
        onFail: (reason) => failures.push(reason),
      });
    let receiver = makeReceiver();
    (pc.ondatachannel as ((event: RTCDataChannelEvent) => void) | null)?.({
      channel,
    } as RTCDataChannelEvent);
    (channel as unknown as { readyState: string }).readyState = "open";
    (channel.onopen as (() => void) | null)?.();
    (channel.onmessage as ((event: MessageEvent) => void) | null)?.({
      data: "bad",
    } as MessageEvent);
    expect(failures).toEqual(["failed"]);
    receiver.close();
    failures.length = 0;
    receiver = makeReceiver();
    (pc.ondatachannel as ((event: RTCDataChannelEvent) => void) | null)?.({
      channel,
    } as RTCDataChannelEvent);
    (channel as unknown as { readyState: string }).readyState = "open";
    (channel.onopen as (() => void) | null)?.();
    (channel.onmessage as ((event: MessageEvent) => void) | null)?.({
      data: new Uint8Array(3).buffer,
    } as MessageEvent);
    expect(failures).toEqual(["failed"]);
    receiver.close();
  });

  it("queues a candidate until the remote description is installed", async () => {
    const { FileTransfer } = await import("./file-transfer.js");
    const addIceCandidate = vi.fn(async () => {});
    let pc!: Record<string, unknown>;
    const receiver = new FileTransfer({
      role: "receiver",
      size: 2,
      createPeerConnection: () => {
        pc = {
          connectionState: "new",
          onicecandidate: null,
          onconnectionstatechange: null,
          ondatachannel: null,
          createDataChannel: vi.fn(),
          createOffer: async () => ({ type: "offer", sdp: "" }),
          createAnswer: async () => ({ type: "answer", sdp: "answer" }),
          setLocalDescription: async () => {},
          setRemoteDescription: async () => {},
          addIceCandidate,
          close: vi.fn(),
        };
        return pc as unknown as RTCPeerConnection;
      },
      sendSignal: () => true,
      onOpen: () => {},
      onProgress: () => {},
      onComplete: () => {},
      onFail: () => {},
    });
    receiver.signal({
      v: 1,
      type: "signal",
      step: "candidate",
      candidate: "candidate:early",
      sdpMid: "0",
      sdpMLineIndex: 0,
    });
    await Promise.resolve();
    expect(addIceCandidate).not.toHaveBeenCalled();
    receiver.signal({
      v: 1,
      type: "signal",
      step: "description",
      sdp: "offer",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(addIceCandidate).toHaveBeenCalledWith({
      candidate: "candidate:early",
      sdpMid: "0",
      sdpMLineIndex: 0,
    });
    receiver.close();
  });
});
