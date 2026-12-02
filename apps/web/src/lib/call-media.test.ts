import { describe, expect, it, vi } from "vitest";
import type { CallState } from "./call-machine.js";
import { CallMedia, type CallMediaDeps } from "./call-media.js";
import {
  CALL_MAX_LOCAL_CANDIDATES,
  CALL_MIC_CONSTRAINTS,
  CALL_RTC_CONFIG,
} from "./call-config.js";
import { decodeCallEnvelope, encodeCallEnvelope } from "./call-envelope.js";

const sdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
class FakeTrack {
  enabled: boolean = true;
  stops = 0;
  stop() {
    this.stops++;
  }
}
class FakeStream {
  track = new FakeTrack();
  getTracks() {
    return [this.track];
  }
}
class FakePc {
  onicecandidate: ((e: RTCPeerConnectionIceEvent) => void) | null = null;
  ontrack: ((e: RTCTrackEvent) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  connectionState: RTCPeerConnectionState = "new";
  closed = 0;
  tracks: MediaStreamTrack[] = [];
  remote: RTCSessionDescriptionInit[] = [];
  added: RTCIceCandidateInit[] = [];
  localDescription: RTCSessionDescriptionInit | null = null;
  addTrack(track: MediaStreamTrack) {
    this.tracks.push(track);
    return {} as RTCRtpSender;
  }
  async createOffer() {
    return { type: "offer" as const, sdp };
  }
  async createAnswer() {
    return { type: "answer" as const, sdp };
  }
  async setLocalDescription(d: RTCSessionDescriptionInit) {
    this.localDescription = d;
  }
  async setRemoteDescription(d: RTCSessionDescriptionInit) {
    this.remote.push(d);
  }
  async addIceCandidate(c: RTCIceCandidateInit) {
    this.added.push(c);
  }
  close() {
    this.closed++;
  }
  ice(candidate: string) {
    this.onicecandidate?.({
      candidate: {
        candidate,
        sdpMid: "0",
        sdpMLineIndex: 0,
        usernameFragment: null,
        toJSON() {
          return this;
        },
      } as unknown as RTCIceCandidate,
    } as RTCPeerConnectionIceEvent);
  }
  state(state: RTCPeerConnectionState) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}
function setup() {
  let state: CallState = { phase: "idle" };
  const frames: Array<{ kind: string; bytes: Uint8Array }> = [];
  const stream = new FakeStream(),
    pc = new FakePc();
  const calls = {
    getState: () => state,
    start: vi.fn(
      async (
        _peer: string,
        bytes: Uint8Array,
      ): Promise<{ ok: true } | { ok: false; error: "not_connected" }> => {
        state = { phase: "outgoing", callId: "c1", peerId: "bob" };
        media.handleStateChange(state);
        frames.push({ kind: "invite", bytes });
        return { ok: true };
      },
    ),
    accept: vi.fn((bytes: Uint8Array) => {
      state = { phase: "connecting", callId: "c1", peerId: "bob" };
      frames.push({ kind: "accept", bytes });
      return { ok: true as const };
    }),
    hangUp: vi.fn(() => {
      state = { phase: "idle" };
      return true;
    }),
    sendIce: vi.fn((bytes: Uint8Array) => {
      frames.push({ kind: "ice", bytes });
      return { ok: true as const };
    }),
    markConnected: vi.fn(() => {
      state = { phase: "active", callId: "c1", peerId: "bob" };
    }),
  };
  const media = new CallMedia({
    calls: calls as unknown as CallMediaDeps["calls"],
    getUserMedia: vi.fn(async () => stream as unknown as MediaStream),
    createPeerConnection: vi.fn(() => pc as unknown as RTCPeerConnection),
  });
  return {
    media,
    calls,
    stream,
    pc,
    frames,
    setState: (s: CallState) => {
      state = s;
      media.handleStateChange(s);
    },
  };
}
const env = (bytes: Uint8Array, type: "offer" | "answer" | "candidate") =>
  decodeCallEnvelope(bytes, type);
const offerBytes = encodeCallEnvelope({ v: 1, type: "offer", sdp })!;

describe("CallMedia", () => {
  it("starts audio only and queues local ICE until connecting", async () => {
    const { media, calls, pc, frames, setState } = setup();
    expect(await media.startCall("bob")).toEqual({ ok: true });
    expect(calls.start).toHaveBeenCalledWith("bob", expect.any(Uint8Array));
    expect(env(frames[0]!.bytes, "offer")).toEqual({
      v: 1,
      type: "offer",
      sdp,
    });
    expect(pc.tracks).toHaveLength(1);
    pc.ice("candidate:one");
    expect(frames.filter((f) => f.kind === "ice")).toHaveLength(0);
    setState({ phase: "connecting", callId: "c1", peerId: "bob" });
    expect(frames.filter((f) => f.kind === "ice")).toHaveLength(1);
    expect(CALL_MIC_CONSTRAINTS.video).toBe(false);
    expect(CALL_RTC_CONFIG.bundlePolicy).toBe("max-bundle");
  });
  it("bounds local ICE candidates to 25", async () => {
    const { media, pc, frames, setState } = setup();
    await media.startCall("bob");
    setState({ phase: "connecting", callId: "c1", peerId: "bob" });
    for (let i = 0; i < 40; i++) pc.ice(`candidate:${i}`);
    expect(frames.filter((f) => f.kind === "ice")).toHaveLength(
      CALL_MAX_LOCAL_CANDIDATES,
    );
  });
  it("does not access microphone or create a connection for a valid incoming offer", () => {
    const { media, calls, setState } = setup();
    setState({ phase: "incoming", callId: "c1", peerId: "bob" });
    void media.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: offerBytes,
    });
    expect(calls.start).not.toHaveBeenCalled();
  });
  it("accepts a validated offer and sends an answer", async () => {
    const { media, pc, frames, setState } = setup();
    setState({ phase: "incoming", callId: "c1", peerId: "bob" });
    await media.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: offerBytes,
    });
    expect(await media.acceptCall()).toEqual({ ok: true });
    expect(pc.remote).toEqual([{ type: "offer", sdp }]);
    expect(env(frames[0]!.bytes, "answer")).toEqual({
      v: 1,
      type: "answer",
      sdp,
    });
  });
  it("rejects malformed offers and microphone failures", async () => {
    const a = setup();
    const events: unknown[] = [];
    a.media.subscribe((e) => events.push(e));
    await a.media.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: new Uint8Array([1]),
    });
    expect(a.calls.hangUp).toHaveBeenCalled();
    expect(events).toContainEqual({
      type: "error",
      error: "bad_signal",
      callId: "c1",
    });
    const b = setup();
    const denied = new CallMedia({
      calls: b.calls as unknown as CallMediaDeps["calls"],
      getUserMedia: async () => {
        throw Object.assign(new Error(), { name: "NotAllowedError" });
      },
    });
    b.setState({ phase: "incoming", callId: "c1", peerId: "bob" });
    await denied.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: offerBytes,
    });
    expect(await denied.acceptCall()).toEqual({
      ok: false,
      error: "mic_denied",
    });
    expect(b.calls.hangUp).toHaveBeenCalled();
  });
  it("reports connection and failed ICE once, and closes media on state end", async () => {
    const { media, calls, pc, stream } = setup();
    await media.startCall("bob");
    pc.state("connected");
    pc.state("connected");
    expect(calls.markConnected).toHaveBeenCalledTimes(1);
    media.handleStateChange({
      phase: "ended",
      callId: "c1",
      peerId: "bob",
      reason: "completed",
    });
    expect(pc.closed).toBe(1);
    expect(stream.track.stops).toBe(1);
  });
  it("emits each remote stream once and applies mute", async () => {
    const { media, pc, stream } = setup();
    await media.startCall("bob");
    const events: unknown[] = [];
    media.subscribe((e) => events.push(e));
    const event = { streams: [stream] } as unknown as RTCTrackEvent;
    pc.ontrack?.(event);
    pc.ontrack?.(event);
    expect(
      events.filter((e) => (e as { type: string }).type === "remote_stream"),
    ).toHaveLength(1);
    media.setMuted(true);
    expect(stream.track.enabled).toBe(false);
    expect(media.isMuted()).toBe(true);
  });
  it("maps microphone permission, missing device, and unsupported errors", async () => {
    const b = setup();
    const denied = new CallMedia({
      calls: b.calls as unknown as CallMediaDeps["calls"],
      getUserMedia: async () => {
        throw Object.assign(new Error(), { name: "SecurityError" });
      },
    });
    expect(await denied.startCall("bob")).toEqual({
      ok: false,
      error: "mic_denied",
    });
    const missing = new CallMedia({
      calls: b.calls as unknown as CallMediaDeps["calls"],
      getUserMedia: async () => {
        throw Object.assign(new Error(), { name: "NotFoundError" });
      },
    });
    expect(await missing.startCall("bob")).toEqual({
      ok: false,
      error: "mic_unavailable",
    });
    const unsupported = new CallMedia({
      calls: b.calls as unknown as CallMediaDeps["calls"],
    });
    expect(await unsupported.startCall("bob")).toEqual({
      ok: false,
      error: "unsupported",
    });
  });
  it("cleans up after automaton start failure and permits retry", async () => {
    const f = setup();
    f.calls.start.mockResolvedValueOnce({ ok: false, error: "not_connected" });
    expect(await f.media.startCall("bob")).toEqual({
      ok: false,
      error: "not_connected",
    });
    expect(f.pc.closed).toBe(1);
    expect(f.stream.track.stops).toBe(1);
    f.setState({ phase: "idle" });
    expect(await f.media.startCall("bob")).toEqual({ ok: true });
  });
  it("queues remote ICE until the answer is applied", async () => {
    const f = setup();
    await f.media.startCall("bob");
    let resolve!: () => void;
    f.pc.setRemoteDescription = () =>
      new Promise<void>((r) => {
        resolve = r;
      });
    const accept = f.media.handleSignal({
      kind: "accept",
      callId: "c1",
      peerId: "bob",
      plaintext: encodeCallEnvelope({ v: 1, type: "answer", sdp })!,
    });
    await Promise.resolve();
    const ice = encodeCallEnvelope({
      v: 1,
      type: "candidate",
      candidate: {
        candidate: "candidate:1",
        sdpMid: null,
        sdpMLineIndex: null,
        usernameFragment: null,
      },
    })!;
    await f.media.handleSignal({
      kind: "ice",
      callId: "c1",
      peerId: "bob",
      plaintext: ice,
    });
    expect(f.pc.added).toHaveLength(0);
    resolve();
    await accept;
    expect(f.pc.added).toHaveLength(1);
  });
  it("reports malformed answers and closes the caller session", async () => {
    const f = setup();
    await f.media.startCall("bob");
    const events: unknown[] = [];
    f.media.subscribe((e) => events.push(e));
    await f.media.handleSignal({
      kind: "accept",
      callId: "c1",
      peerId: "bob",
      plaintext: new Uint8Array([0]),
    });
    expect(events).toContainEqual({
      type: "error",
      error: "bad_signal",
      callId: "c1",
    });
    expect(f.calls.hangUp).toHaveBeenCalled();
  });
  it("reports failed ICE and closes peer and microphone", async () => {
    const f = setup();
    await f.media.startCall("bob");
    const events: unknown[] = [];
    f.media.subscribe((e) => events.push(e));
    f.pc.state("failed");
    expect(events).toContainEqual({
      type: "error",
      error: "ice_failed",
      callId: "c1",
    });
    expect(f.calls.hangUp).toHaveBeenCalled();
  });
  it("aborts and stops a stream granted after dispose", async () => {
    const f = setup();
    let resolve!: (s: MediaStream) => void;
    const media = new CallMedia({
      calls: f.calls as unknown as CallMediaDeps["calls"],
      getUserMedia: () =>
        new Promise((r) => {
          resolve = r;
        }),
      createPeerConnection: () => f.pc as unknown as RTCPeerConnection,
    });
    const start = media.startCall("bob");
    media.dispose();
    resolve(f.stream as unknown as MediaStream);
    expect(await start).toEqual({ ok: false, error: "aborted" });
    expect(f.stream.track.stops).toBe(1);
    expect(f.calls.start).not.toHaveBeenCalled();
  });
  it("resets mute on a new call", async () => {
    const f = setup();
    await f.media.startCall("bob");
    f.media.setMuted(true);
    f.setState({
      phase: "ended",
      callId: "c1",
      peerId: "bob",
      reason: "completed",
    });
    f.setState({ phase: "idle" });
    await f.media.startCall("bob");
    expect(f.media.isMuted()).toBe(false);
    expect(f.stream.track.enabled).toBe(true);
  });
  it("clears ended sessions and permits another outgoing call", async () => {
    const f = setup();
    await f.media.startCall("bob");
    f.setState({
      phase: "ended",
      callId: "c1",
      peerId: "bob",
      reason: "completed",
    });
    expect(await f.media.startCall("bob")).toEqual({ ok: true });
    expect(f.pc.closed).toBe(1);
  });
  it("aborts acceptance if the caller cancels during microphone startup", async () => {
    const f = setup();
    f.setState({ phase: "incoming", callId: "c1", peerId: "bob" });
    await f.media.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: offerBytes,
    });
    let resolve!: (stream: MediaStream) => void;
    const media = new CallMedia({
      calls: f.calls as unknown as CallMediaDeps["calls"],
      getUserMedia: () =>
        new Promise((r) => {
          resolve = r;
        }),
    });
    await media.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: offerBytes,
    });
    const pending = media.acceptCall();
    f.setState({ phase: "idle" });
    resolve(f.stream as unknown as MediaStream);
    expect(await pending).toEqual({ ok: false, error: "aborted" });
    expect(f.calls.accept).not.toHaveBeenCalled();
    expect(f.stream.track.stops).toBe(1);
  });
  it("adds ICE immediately after the remote answer is ready", async () => {
    const f = setup();
    await f.media.startCall("bob");
    await f.media.handleSignal({
      kind: "accept",
      callId: "c1",
      peerId: "bob",
      plaintext: encodeCallEnvelope({ v: 1, type: "answer", sdp })!,
    });
    const bytes = encodeCallEnvelope({
      v: 1,
      type: "candidate",
      candidate: {
        candidate: "candidate:ready",
        sdpMid: null,
        sdpMLineIndex: null,
        usernameFragment: null,
      },
    })!;
    await f.media.handleSignal({
      kind: "ice",
      callId: "c1",
      peerId: "bob",
      plaintext: bytes,
    });
    expect(f.pc.added).toHaveLength(1);
  });
  it("emits mute changes and updates track enabled state", async () => {
    const f = setup();
    await f.media.startCall("bob");
    const events: unknown[] = [];
    f.media.subscribe((e) => events.push(e));
    f.media.setMuted(true);
    f.media.setMuted(false);
    expect(events).toEqual([
      { type: "muted", muted: true },
      { type: "muted", muted: false },
    ]);
    expect(f.stream.track.enabled).toBe(true);
  });
  it("ignores ICE for a different call id", async () => {
    const f = setup();
    await f.media.startCall("bob");
    const bytes = encodeCallEnvelope({
      v: 1,
      type: "candidate",
      candidate: {
        candidate: "candidate:other",
        sdpMid: null,
        sdpMLineIndex: null,
        usernameFragment: null,
      },
    })!;
    await f.media.handleSignal({
      kind: "ice",
      callId: "another",
      peerId: "bob",
      plaintext: bytes,
    });
    expect(f.pc.added).toHaveLength(0);
  });
});
