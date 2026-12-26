import { describe, expect, it, vi } from "vitest";
import { bytesToHex, deriveKeys } from "@messages/crypto";
import { CallMachine, type CallState } from "./call-machine.js";
import { CallMedia, type CallMediaDeps } from "./call-media.js";
import {
  CALL_VIDEO_CONSTRAINTS,
  CALL_VIDEO_MAX_BITRATE,
  CALL_VIDEO_MAX_FRAMERATE,
  CALL_MAX_LOCAL_CANDIDATES,
  CALL_MIC_CONSTRAINTS,
  CALL_RTC_CONFIG,
} from "./call-config.js";
import { decodeCallEnvelope, encodeCallEnvelope } from "./call-envelope.js";

const sdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
const videoSdp =
  "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n";
class FakeTrack {
  constructor(readonly kind: "audio" | "video" = "audio") {}
  enabled: boolean = true;
  muted = false;
  stops = 0;
  private listeners = new Map<string, Set<() => void>>();
  stop() {
    this.stops++;
  }
  addEventListener(type: "mute" | "unmute", listener: () => void) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }
  removeEventListener(type: "mute" | "unmute", listener: () => void) {
    this.listeners.get(type)?.delete(listener);
  }
  emit(type: "mute" | "unmute") {
    this.muted = type === "mute";
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}
class FakeStream {
  track = new FakeTrack();
  tracks: FakeTrack[];
  constructor(kind: "audio" | "video" = "audio") {
    this.track = new FakeTrack(kind);
    this.tracks = [this.track];
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === "video");
  }
  addTrack(track: FakeTrack) {
    if (!this.tracks.includes(track)) this.tracks.push(track);
  }
}
class FakeMediaStream {
  tracks: FakeTrack[] = [];
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === "video");
  }
  addTrack(track: FakeTrack) {
    if (!this.tracks.includes(track)) this.tracks.push(track);
  }
}
class FakeSender {
  constructor(public track: MediaStreamTrack | null) {}
  parameters = {
    encodings: [{}] as RTCRtpEncodingParameters[],
  };
  replaceTrack = vi.fn(async (track: MediaStreamTrack | null) => {
    this.track = track;
  });
  getParameters() {
    return this.parameters;
  }
  setParameters = vi.fn(async () => undefined);
}
class FakeTransceiver {
  direction: RTCRtpTransceiverDirection = "sendrecv";
  currentDirection: RTCRtpTransceiverDirection | null = "sendrecv";
  codecPreferences: RTCRtpCodec[] = [];
  constructor(
    readonly sender: FakeSender,
    readonly receiver: { track: MediaStreamTrack },
  ) {}
  setCodecPreferences(codecs: RTCRtpCodec[]) {
    this.codecPreferences = codecs;
  }
}
class FakePc {
  onicecandidate: ((e: RTCPeerConnectionIceEvent) => void) | null = null;
  ontrack: ((e: RTCTrackEvent) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  connectionState: RTCPeerConnectionState = "new";
  closed = 0;
  tracks: MediaStreamTrack[] = [];
  senders: FakeSender[] = [];
  transceivers: FakeTransceiver[] = [];
  remote: RTCSessionDescriptionInit[] = [];
  offers: (RTCOfferOptions | undefined)[] = [];
  emitCandidateOnLocal = false;
  added: RTCIceCandidateInit[] = [];
  localDescription: RTCSessionDescriptionInit | null = null;
  answerVideoDirection: RTCRtpTransceiverDirection | null | undefined =
    undefined;
  framesDecoded = 0;
  statsError = false;
  addTrack(track: MediaStreamTrack, stream?: MediaStream) {
    void stream;
    this.tracks.push(track);
    const sender = new FakeSender(track);
    this.senders.push(sender);
    const receiver = new FakeTrack(
      track.kind === "video" ? "video" : "audio",
    ) as unknown as MediaStreamTrack;
    const transceiver = new FakeTransceiver(sender, { track: receiver });
    this.transceivers.push(transceiver);
    return sender as unknown as RTCRtpSender;
  }
  async createOffer(options?: RTCOfferOptions) {
    this.offers.push(options);
    return { type: "offer" as const, sdp };
  }
  async createAnswer() {
    return { type: "answer" as const, sdp };
  }
  async setLocalDescription(d: RTCSessionDescriptionInit) {
    this.localDescription = d;
    if (this.emitCandidateOnLocal)
      this.ice("candidate:during-local-description");
  }
  async setRemoteDescription(d: RTCSessionDescriptionInit) {
    this.remote.push(d);
    if (d.type === "offer" && d.sdp?.includes("m=video")) {
      const video = this.transceivers.find(
        (transceiver) => transceiver.receiver.track.kind === "video",
      );
      if (!video) {
        const receiver = new FakeTrack("video") as unknown as MediaStreamTrack;
        this.transceivers.push(
          new FakeTransceiver(new FakeSender(null), { track: receiver }),
        );
      }
    }
    if (d.type === "answer") {
      const video = this.transceivers.find(
        (transceiver) => transceiver.receiver.track.kind === "video",
      );
      if (video)
        video.currentDirection =
          this.answerVideoDirection === undefined
            ? d.sdp?.includes("m=video")
              ? "sendrecv"
              : "inactive"
            : this.answerVideoDirection;
    }
  }
  async addIceCandidate(c: RTCIceCandidateInit) {
    this.added.push(c);
  }
  close() {
    this.closed++;
  }
  getSenders() {
    return this.senders as unknown as RTCRtpSender[];
  }
  getTransceivers() {
    return this.transceivers as unknown as RTCRtpTransceiver[];
  }
  getStats = vi.fn(async () => {
    if (this.statsError) throw new Error("stats unavailable");
    return new Map([
      [
        "video",
        {
          type: "inbound-rtp",
          kind: "video",
          framesDecoded: this.framesDecoded,
        },
      ],
    ]) as unknown as RTCStatsReport;
  });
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
    videoStream = new FakeStream("video"),
    secondVideoStream = new FakeStream("video"),
    pc = new FakePc();
  let videoRequests = 0;
  const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
    if (!constraints.video) return stream as unknown as MediaStream;
    videoRequests++;
    return (videoRequests === 1
      ? videoStream
      : secondVideoStream) as unknown as MediaStream;
  });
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
    accept: vi.fn(
      (
        bytes: Uint8Array,
      ): { ok: true } | { ok: false; error: "not_connected" } => {
        state = { phase: "connecting", callId: "c1", peerId: "bob" };
        media.handleStateChange(state);
        frames.push({ kind: "accept", bytes });
        return { ok: true };
      },
    ),
    hangUp: vi.fn(() => {
      state = { phase: "idle" };
      return true;
    }),
    sendIce: vi.fn(
      (
        bytes: Uint8Array,
      ): { ok: true } | { ok: false; error: "not_connected" } => {
        frames.push({ kind: "ice", bytes });
        return { ok: true as const };
      },
    ),
    markConnected: vi.fn(() => {
      state = { phase: "active", callId: "c1", peerId: "bob" };
    }),
    peerConnectionState: vi.fn(),
  };
  const media = new CallMedia({
    calls: calls as unknown as CallMediaDeps["calls"],
    getUserMedia,
    createPeerConnection: vi.fn(() => pc as unknown as RTCPeerConnection),
  });
  return {
    media,
    calls,
    stream,
    videoStream,
    secondVideoStream,
    pc,
    frames,
    setState: (s: CallState) => {
      state = s;
      media.handleStateChange(s);
    },
    getUserMedia,
  };
}
const aliceKeys = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);
const bobKeys = deriveKeys(
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
);
const aliceId = bytesToHex(aliceKeys.identity.publicKey);
const bobId = bytesToHex(bobKeys.identity.publicKey);
const waitForRelay = () => new Promise((resolve) => setTimeout(resolve, 5));
function setupRealPair(bobMic?: () => Promise<MediaStream>) {
  const aliceStream = new FakeStream();
  const bobStream = new FakeStream();
  const alicePc = new FakePc();
  const bobPc = new FakePc();
  const aliceFrames: string[] = [];
  const machines: Partial<Record<"alice" | "bob", CallMachine>> = {};
  const medias: Partial<Record<"alice" | "bob", CallMedia>> = {};
  const setTimer = (() => 0) as unknown as typeof setTimeout;
  const clearTimer: typeof clearTimeout = (() => {}) as typeof clearTimeout;
  const aliceMachine = new CallMachine({
    selfId: aliceId,
    encryptionPrivateKey: aliceKeys.encryption.privateKey,
    getPeerKey: async () => bobKeys.encryption.publicKey,
    sendFrame: (frame) => {
      aliceFrames.push(frame.kind);
      setTimeout(
        () => void machines.bob!.handleFrame({ ...frame, from: aliceId }),
        0,
      );
      return true;
    },
    setTimer,
    clearTimer,
    onSignal: (signal) => {
      void medias.alice!.handleSignal(signal);
    },
    onChange: (state) => medias.alice!.handleStateChange(state),
  });
  machines.alice = aliceMachine;
  const bobMachine = new CallMachine({
    selfId: bobId,
    encryptionPrivateKey: bobKeys.encryption.privateKey,
    getPeerKey: async () => aliceKeys.encryption.publicKey,
    sendFrame: (frame) => {
      setTimeout(
        () => void machines.alice!.handleFrame({ ...frame, from: bobId }),
        0,
      );
      return true;
    },
    setTimer,
    clearTimer,
    onSignal: (signal) => {
      void medias.bob!.handleSignal(signal);
    },
    onChange: (state) => medias.bob!.handleStateChange(state),
  });
  machines.bob = bobMachine;
  const aliceGetUserMedia = vi.fn(
    async () => aliceStream as unknown as MediaStream,
  );
  const bobGetUserMedia = vi.fn(
    bobMic ?? (async () => bobStream as unknown as MediaStream),
  );
  const aliceMedia = new CallMedia({
    calls: aliceMachine,
    getUserMedia: aliceGetUserMedia,
    createPeerConnection: () => alicePc as unknown as RTCPeerConnection,
  });
  medias.alice = aliceMedia;
  const bobMedia = new CallMedia({
    calls: bobMachine,
    getUserMedia: bobGetUserMedia,
    createPeerConnection: () => bobPc as unknown as RTCPeerConnection,
  });
  medias.bob = bobMedia;
  return {
    aliceMachine,
    bobMachine,
    aliceMedia,
    bobMedia,
    alicePc,
    bobPc,
    aliceStream,
    bobStream,
    aliceFrames,
    aliceGetUserMedia,
    bobGetUserMedia,
    dispose() {
      aliceMachine.dispose();
      bobMachine.dispose();
      aliceMedia.dispose();
      bobMedia.dispose();
    },
  };
}
const env = (bytes: Uint8Array, type: "offer" | "answer" | "candidate") =>
  decodeCallEnvelope(bytes, type);
const offerBytes = encodeCallEnvelope({ v: 1, type: "offer", sdp })!;
const videoOfferBytes = encodeCallEnvelope({
  v: 1,
  type: "offer",
  sdp: videoSdp,
})!;

describe("CallMedia", () => {
  it("starts audio only and queues local ICE until connecting", async () => {
    const { media, calls, pc, frames, setState, getUserMedia } = setup();
    expect(await media.startCall("bob")).toEqual({ ok: true });
    expect(calls.start).toHaveBeenCalledWith(
      "bob",
      expect.any(Uint8Array),
      "audio",
    );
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
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia).toHaveBeenCalledWith(CALL_MIC_CONSTRAINTS);
  });
  it("starts with microphone first and adds a requested video track", async () => {
    const { media, calls, pc, videoStream, getUserMedia } = setup();
    const events: unknown[] = [];
    media.subscribe((event) => events.push(event));
    expect(await media.startCall("bob", { video: true })).toEqual({ ok: true });
    expect(getUserMedia.mock.calls.map(([constraints]) => constraints)).toEqual(
      [CALL_MIC_CONSTRAINTS, CALL_VIDEO_CONSTRAINTS],
    );
    expect(pc.tracks.map((track) => track.kind)).toEqual(["audio", "video"]);
    expect(calls.start).toHaveBeenCalled();
    expect(events).toContainEqual({
      type: "local_video",
      stream: videoStream,
    });
    expect(media.hasVideo()).toBe(true);
    expect(media.isCameraEnabled()).toBe(true);
  });
  it("cleans up audio and closes the session when camera access is denied", async () => {
    const f = setup();
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      if (constraints.video)
        throw Object.assign(new Error(), { name: "NotAllowedError" });
      return f.stream as unknown as MediaStream;
    });
    const media = new CallMedia({
      calls: f.calls as unknown as CallMediaDeps["calls"],
      getUserMedia,
      createPeerConnection: () => f.pc as unknown as RTCPeerConnection,
    });
    expect(await media.startCall("bob", { video: true })).toEqual({
      ok: false,
      error: "camera_denied",
    });
    expect(f.stream.track.stops).toBe(1);
    expect(f.calls.start).not.toHaveBeenCalled();
    expect(f.pc.closed).toBe(1);
  });
  it("reports camera unavailable errors separately", async () => {
    const f = setup();
    const media = new CallMedia({
      calls: f.calls as unknown as CallMediaDeps["calls"],
      getUserMedia: vi.fn(async (constraints: MediaStreamConstraints) => {
        if (constraints.video)
          throw Object.assign(new Error(), { name: "NotFoundError" });
        return f.stream as unknown as MediaStream;
      }),
      createPeerConnection: () => f.pc as unknown as RTCPeerConnection,
    });
    expect(await media.startCall("bob", { video: true })).toEqual({
      ok: false,
      error: "camera_unavailable",
    });
  });
  it("detects active and disabled incoming video media lines", async () => {
    for (const [plaintext, expected] of [
      [videoOfferBytes, true],
      [
        encodeCallEnvelope({
          v: 1,
          type: "offer",
          sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 0 UDP/TLS/RTP/SAVPF 96\r\n",
        })!,
        false,
      ],
      [offerBytes, false],
    ] as const) {
      const f = setup();
      f.setState({ phase: "incoming", callId: "c1", peerId: "bob" });
      await f.media.handleSignal({
        kind: "invite",
        callId: "c1",
        peerId: "bob",
        plaintext,
      });
      expect(f.media.incomingHasVideo()).toBe(expected);
    }
  });
  it("accepts video when requested and adds it to the peer connection", async () => {
    const f = setup();
    f.setState({ phase: "incoming", callId: "c1", peerId: "bob" });
    await f.media.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: videoOfferBytes,
    });
    expect(await f.media.acceptCall({ video: true })).toEqual({ ok: true });
    expect(f.pc.tracks.map((track) => track.kind)).toEqual(["audio", "video"]);
    expect(
      f.getUserMedia.mock.calls.map(([constraints]) => constraints),
    ).toEqual([CALL_MIC_CONSTRAINTS, CALL_VIDEO_CONSTRAINTS]);
    expect(f.media.hasVideo()).toBe(true);
  });
  it("keeps incoming active after camera denial so audio-only can retry", async () => {
    const f = setup();
    let videoRequests = 0;
    const media = new CallMedia({
      calls: f.calls as unknown as CallMediaDeps["calls"],
      getUserMedia: vi.fn(async (constraints: MediaStreamConstraints) => {
        if (!constraints.video) return f.stream as unknown as MediaStream;
        videoRequests++;
        if (videoRequests === 1)
          throw Object.assign(new Error(), { name: "NotAllowedError" });
        return f.videoStream as unknown as MediaStream;
      }),
      createPeerConnection: () => f.pc as unknown as RTCPeerConnection,
    });
    f.setState({ phase: "incoming", callId: "c1", peerId: "bob" });
    await media.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: videoOfferBytes,
    });
    expect(await media.acceptCall({ video: true })).toEqual({
      ok: false,
      error: "camera_denied",
    });
    expect(f.calls.hangUp).not.toHaveBeenCalled();
    expect(media.incomingHasVideo()).toBe(true);
    expect(await media.acceptCall({ video: false })).toEqual({ ok: true });
    expect(f.calls.accept).toHaveBeenCalled();
  });
  it("deactivates offered video when the callee declines it", async () => {
    const f = setup();
    f.setState({ phase: "incoming", callId: "c1", peerId: "bob" });
    await f.media.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: videoOfferBytes,
    });
    expect(await f.media.acceptCall({ video: false })).toEqual({ ok: true });
    const video = f.pc.transceivers.find(
      (transceiver) => transceiver.receiver.track.kind === "video",
    );
    expect(video?.direction).toBe("inactive");
    expect(f.getUserMedia).toHaveBeenCalledTimes(1);
    expect(f.media.hasVideo()).toBe(false);
  });
  it("does not request a camera when the offer has no video", async () => {
    const f = setup();
    f.setState({ phase: "incoming", callId: "c1", peerId: "bob" });
    await f.media.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: offerBytes,
    });
    expect(await f.media.acceptCall({ video: true })).toEqual({ ok: true });
    expect(f.getUserMedia).toHaveBeenCalledTimes(1);
    expect(f.pc.tracks.map((track) => track.kind)).toEqual(["audio"]);
  });
  it("stops a declined local camera after applying the answer", async () => {
    const f = setup();
    const events: unknown[] = [];
    await f.media.startCall("bob", { video: true });
    f.media.subscribe((event) => events.push(event));
    f.pc.answerVideoDirection = "inactive";
    await f.media.handleSignal({
      kind: "accept",
      callId: "c1",
      peerId: "bob",
      plaintext: encodeCallEnvelope({
        v: 1,
        type: "answer",
        sdp: videoSdp,
      })!,
    });
    expect(f.videoStream.track.stops).toBe(1);
    const video = f.pc.transceivers.find(
      (transceiver) => transceiver.receiver.track.kind === "video",
    );
    expect(video?.sender.track).toBeNull();
    expect(events).toContainEqual({ type: "video_declined" });
    expect(events).toContainEqual({ type: "local_video", stream: null });
    expect(events).toContainEqual({ type: "camera", enabled: false });
    expect(f.media.isCameraEnabled()).toBe(false);
    expect(f.media.hasVideo()).toBe(false);
    expect(await f.media.setCameraEnabled(true)).toEqual({
      ok: false,
      error: "wrong_state",
    });
  });
  it.each([
    ["inactive", true],
    ["recvonly", true],
    [null, true],
    ["sendonly", false],
    ["sendrecv", false],
  ] as const)(
    "treats answer video direction %s as %s",
    async (direction, declined) => {
      const f = setup();
      const events: unknown[] = [];
      await f.media.startCall("bob", { video: true });
      f.media.subscribe((event) => events.push(event));
      f.pc.answerVideoDirection = direction;
      await f.media.handleSignal({
        kind: "accept",
        callId: "c1",
        peerId: "bob",
        plaintext: encodeCallEnvelope({
          v: 1,
          type: "answer",
          sdp: videoSdp,
        })!,
      });
      expect(
        events.some(
          (event) => (event as { type?: string }).type === "video_declined",
        ),
      ).toBe(declined);
      expect(f.media.hasVideo()).toBe(!declined);
    },
  );
  it("disables and re-enables the camera without renegotiation", async () => {
    const f = setup();
    const events: unknown[] = [];
    await f.media.startCall("bob", { video: true });
    f.media.subscribe((event) => events.push(event));
    const videoSender = f.pc.senders.find(
      (sender) => sender.track?.kind === "video",
    )!;
    expect(await f.media.setCameraEnabled(false)).toEqual({ ok: true });
    expect(f.videoStream.track.stops).toBe(1);
    expect(videoSender.replaceTrack).toHaveBeenCalledWith(null);
    expect(events).toContainEqual({ type: "local_video", stream: null });
    expect(events).toContainEqual({ type: "camera", enabled: false });
    expect(await f.media.setCameraEnabled(true)).toEqual({ ok: true });
    expect(videoSender.replaceTrack).toHaveBeenCalledWith(
      f.secondVideoStream.track,
    );
    expect(f.media.isCameraEnabled()).toBe(true);
    expect(f.media.hasVideo()).toBe(true);
    expect(f.pc.remote).toHaveLength(0);
  });
  it("returns camera errors without ending a call when re-enabling", async () => {
    const f = setup();
    let videoRequests = 0;
    const media = new CallMedia({
      calls: f.calls as unknown as CallMediaDeps["calls"],
      getUserMedia: vi.fn(async (constraints: MediaStreamConstraints) => {
        if (!constraints.video) return f.stream as unknown as MediaStream;
        videoRequests++;
        if (videoRequests === 2)
          throw Object.assign(new Error(), { name: "SecurityError" });
        return f.videoStream as unknown as MediaStream;
      }),
      createPeerConnection: () => f.pc as unknown as RTCPeerConnection,
    });
    await media.startCall("bob", { video: true });
    expect(await media.setCameraEnabled(false)).toEqual({ ok: true });
    expect(await media.setCameraEnabled(true)).toEqual({
      ok: false,
      error: "camera_denied",
    });
    expect(media.hasVideo()).toBe(true);
    expect(f.pc.closed).toBe(0);
  });
  it("rejects camera changes without a video sender", async () => {
    const f = setup();
    await f.media.startCall("bob");
    expect(await f.media.setCameraEnabled(false)).toEqual({
      ok: false,
      error: "wrong_state",
    });
  });
  it("emits remote video activity for mute and unmute", async () => {
    vi.stubGlobal("MediaStream", FakeMediaStream);
    try {
      const f = setup();
      await f.media.startCall("bob");
      const events: unknown[] = [];
      f.media.subscribe((event) => events.push(event));
      const remoteVideo = new FakeStream("video");
      f.pc.ontrack?.({
        track: remoteVideo.track,
        streams: [remoteVideo],
      } as unknown as RTCTrackEvent);
      remoteVideo.track.emit("mute");
      remoteVideo.track.emit("unmute");
      expect(events).toContainEqual({ type: "remote_video", active: true });
      expect(events).toContainEqual({ type: "remote_video", active: false });
      f.setState({ phase: "idle" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses two stale frame checks to detect remote video inactivity", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("MediaStream", FakeMediaStream);
    try {
      const f = setup();
      await f.media.startCall("bob");
      const events: unknown[] = [];
      f.media.subscribe((event) => events.push(event));
      const remoteVideo = new FakeMediaStream();
      const remoteTrack = new FakeTrack("video");
      remoteVideo.addTrack(remoteTrack);
      f.pc.framesDecoded = 10;
      f.pc.ontrack?.({
        track: remoteTrack as unknown as MediaStreamTrack,
        streams: [remoteVideo],
      } as unknown as RTCTrackEvent);
      expect(vi.getTimerCount()).toBe(1);

      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(1000);
      expect(events).not.toContainEqual({
        type: "remote_video",
        active: false,
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(events).toContainEqual({
        type: "remote_video",
        active: false,
      });

      f.pc.framesDecoded = 11;
      await vi.advanceTimersByTimeAsync(1000);
      expect(events).toContainEqual({
        type: "remote_video",
        active: true,
      });
      f.setState({ phase: "idle" });
      expect(vi.getTimerCount()).toBe(0);
      const calls = f.pc.getStats.mock.calls.length;
      await vi.advanceTimersByTimeAsync(3000);
      expect(f.pc.getStats).toHaveBeenCalledTimes(calls);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("stops remote video polling when video is declined", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("MediaStream", FakeMediaStream);
    try {
      const f = setup();
      await f.media.startCall("bob", { video: true });
      const remoteVideo = new FakeMediaStream();
      const remoteTrack = new FakeTrack("video");
      remoteVideo.addTrack(remoteTrack);
      f.pc.ontrack?.({
        track: remoteTrack as unknown as MediaStreamTrack,
        streams: [remoteVideo],
      } as unknown as RTCTrackEvent);
      f.pc.answerVideoDirection = "inactive";
      await f.media.handleSignal({
        kind: "accept",
        callId: "c1",
        peerId: "bob",
        plaintext: encodeCallEnvelope({
          v: 1,
          type: "answer",
          sdp: videoSdp,
        })!,
      });
      const calls = f.pc.getStats.mock.calls.length;
      await vi.advanceTimersByTimeAsync(3000);
      expect(f.pc.getStats).toHaveBeenCalledTimes(calls);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("ignores remote video statistics failures", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("MediaStream", FakeMediaStream);
    try {
      const f = setup();
      await f.media.startCall("bob");
      const remoteVideo = new FakeMediaStream();
      const remoteTrack = new FakeTrack("video");
      remoteVideo.addTrack(remoteTrack);
      f.pc.ontrack?.({
        track: remoteTrack as unknown as MediaStreamTrack,
        streams: [remoteVideo],
      } as unknown as RTCTrackEvent);
      f.pc.statsError = true;

      await vi.advanceTimersByTimeAsync(1000);
      expect(f.media.isCameraEnabled()).toBe(false);
      f.setState({ phase: "idle" });
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
  it("stops local video when the call ends", async () => {
    const f = setup();
    await f.media.startCall("bob", { video: true });
    f.setState({
      phase: "ended",
      callId: "c1",
      peerId: "bob",
      reason: "completed",
    });
    expect(f.videoStream.track.stops).toBe(1);
    expect(f.media.isCameraEnabled()).toBe(false);
  });
  it("prefers only VP8, H264, and RTX for the video transceiver", async () => {
    const f = setup();
    vi.stubGlobal("RTCRtpReceiver", {
      getCapabilities: () => ({
        codecs: [
          { mimeType: "video/VP8" },
          { mimeType: "video/H264" },
          { mimeType: "video/rtx" },
          { mimeType: "video/AV1" },
        ],
      }),
    });
    try {
      await f.media.startCall("bob", { video: true });
      const video = f.pc.transceivers.find(
        (transceiver) => transceiver.receiver.track.kind === "video",
      );
      const audio = f.pc.transceivers.find(
        (transceiver) => transceiver.receiver.track.kind === "audio",
      );
      expect(video?.codecPreferences.map((codec) => codec.mimeType)).toEqual([
        "video/VP8",
        "video/H264",
        "video/rtx",
      ]);
      expect(audio?.codecPreferences).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("applies audio and video sender priorities and bitrates", async () => {
    const f = setup();
    await f.media.startCall("bob", { video: true });
    const audio = f.pc.senders.find(
      (sender) => sender.track?.kind === "audio",
    )!;
    const video = f.pc.senders.find(
      (sender) => sender.track?.kind === "video",
    )!;
    expect(audio.parameters.encodings[0]).toMatchObject({
      priority: "high",
      networkPriority: "high",
    });
    expect(video.parameters.encodings[0]).toMatchObject({
      maxBitrate: CALL_VIDEO_MAX_BITRATE,
      maxFramerate: CALL_VIDEO_MAX_FRAMERATE,
    });
    expect(audio.setParameters).toHaveBeenCalled();
    expect(video.setParameters).toHaveBeenCalled();
  });
  it("does not fail when sender parameter updates are rejected", async () => {
    const f = setup();
    const originalAddTrack = f.pc.addTrack.bind(f.pc);
    f.pc.addTrack = (track: MediaStreamTrack, stream?: MediaStream) => {
      const sender = originalAddTrack(track, stream);
      (sender as unknown as FakeSender).setParameters.mockRejectedValueOnce(
        new Error("unsupported"),
      );
      return sender;
    };
    await expect(f.media.startCall("bob", { video: true })).resolves.toEqual({
      ok: true,
    });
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
  it("forwards disconnected and connected peer states to the call machine", async () => {
    const { media, calls, pc } = setup();
    await media.startCall("bob");
    pc.state("disconnected");
    pc.state("connected");
    expect(calls.peerConnectionState).toHaveBeenNthCalledWith(
      1,
      "disconnected",
    );
    expect(calls.peerConnectionState).toHaveBeenNthCalledWith(2, "connected");
  });
  it.each([
    ["audio", "video"],
    ["video", "audio"],
  ] as const)(
    "combines remote tracks from separate streams when %s arrives first",
    async (firstKind, secondKind) => {
      vi.stubGlobal("MediaStream", FakeMediaStream);
      try {
        const { media, pc } = setup();
        await media.startCall("bob");
        const events: unknown[] = [];
        media.subscribe((event) => events.push(event));
        const first = new FakeStream(firstKind);
        const second = new FakeStream(secondKind);
        const tracks = {
          audio: firstKind === "audio" ? first : second,
          video: firstKind === "video" ? first : second,
        };

        pc.ontrack?.({
          track: tracks[firstKind].track,
          streams: [tracks[firstKind]],
        } as unknown as RTCTrackEvent);
        pc.ontrack?.({
          track: tracks[secondKind].track,
          streams: [tracks[secondKind]],
        } as unknown as RTCTrackEvent);

        const remoteEvents = events.filter(
          (event) => (event as { type: string }).type === "remote_stream",
        ) as Array<{ type: "remote_stream"; stream: FakeMediaStream }>;
        expect(remoteEvents).toHaveLength(1);
        expect(remoteEvents[0]?.stream.getTracks()).toEqual([
          tracks[firstKind].track,
          tracks[secondKind].track,
        ]);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
  it("adds a remote track when event streams is empty", async () => {
    vi.stubGlobal("MediaStream", FakeMediaStream);
    try {
      const { media, pc } = setup();
      await media.startCall("bob");
      const events: unknown[] = [];
      media.subscribe((event) => events.push(event));
      const remote = new FakeStream();

      pc.ontrack?.({
        track: remote.track,
        streams: [],
      } as unknown as RTCTrackEvent);

      const remoteEvents = events.filter(
        (event) => (event as { type: string }).type === "remote_stream",
      ) as Array<{ type: "remote_stream"; stream: FakeMediaStream }>;
      expect(remoteEvents).toHaveLength(1);
      expect(remoteEvents[0]?.stream.getTracks()).toEqual([remote.track]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("does not duplicate a remote track on repeated events", async () => {
    vi.stubGlobal("MediaStream", FakeMediaStream);
    try {
      const { media, pc, stream } = setup();
      await media.startCall("bob");
      const events: unknown[] = [];
      media.subscribe((event) => events.push(event));
      const event = {
        track: stream.track,
        streams: [stream],
      } as unknown as RTCTrackEvent;

      const remoteStream = new FakeMediaStream();
      const addTrack = vi.spyOn(remoteStream, "addTrack");
      vi.stubGlobal(
        "MediaStream",
        vi.fn(function () {
          return remoteStream;
        }),
      );
      pc.ontrack?.(event);
      const remoteEvents = events.filter(
        (event) => (event as { type: string }).type === "remote_stream",
      ) as Array<{ type: "remote_stream"; stream: FakeMediaStream }>;
      pc.ontrack?.(event);

      expect(remoteEvents).toHaveLength(1);
      expect(remoteEvents[0]?.stream.getTracks()).toEqual([stream.track]);
      expect(addTrack).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("emits one remote stream for an ordinary audio call", async () => {
    vi.stubGlobal("MediaStream", FakeMediaStream);
    try {
      const { media, pc, stream } = setup();
      await media.startCall("bob");
      const events: unknown[] = [];
      media.subscribe((event) => events.push(event));

      pc.ontrack?.({
        track: stream.track,
        streams: [stream],
      } as unknown as RTCTrackEvent);

      const remoteEvents = events.filter(
        (event) => (event as { type: string }).type === "remote_stream",
      ) as Array<{ type: "remote_stream"; stream: FakeMediaStream }>;
      expect(remoteEvents).toHaveLength(1);
      expect(remoteEvents[0]?.stream.getTracks()).toEqual([stream.track]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("creates a fresh remote stream after a completed call", async () => {
    vi.stubGlobal("MediaStream", FakeMediaStream);
    try {
      const { media, pc, stream, setState } = setup();
      await media.startCall("bob");
      const events: unknown[] = [];
      media.subscribe((event) => events.push(event));
      pc.ontrack?.({
        track: stream.track,
        streams: [stream],
      } as unknown as RTCTrackEvent);
      setState({
        phase: "ended",
        callId: "c1",
        peerId: "bob",
        reason: "completed",
      });

      await media.startCall("bob");
      const next = new FakeStream();
      pc.ontrack?.({
        track: next.track,
        streams: [next],
      } as unknown as RTCTrackEvent);

      const remoteEvents = events.filter(
        (event) => (event as { type: string }).type === "remote_stream",
      ) as Array<{ type: "remote_stream"; stream: FakeMediaStream }>;
      expect(remoteEvents).toHaveLength(2);
      expect(remoteEvents[1]?.stream).not.toBe(remoteEvents[0]?.stream);
      expect(remoteEvents[1]?.stream.getTracks()).toEqual([next.track]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("clears the remote stream when the session closes", async () => {
    vi.stubGlobal("MediaStream", FakeMediaStream);
    try {
      const { media, pc, stream } = setup();
      await media.startCall("bob");
      const events: unknown[] = [];
      media.subscribe((event) => events.push(event));
      const ontrack = pc.ontrack!;
      pc.ontrack?.({
        track: stream.track,
        streams: [stream],
      } as unknown as RTCTrackEvent);
      media.handleStateChange({
        phase: "ended",
        callId: "c1",
        peerId: "bob",
        reason: "completed",
      });
      const next = new FakeStream();

      ontrack({
        track: next.track,
        streams: [next],
      } as unknown as RTCTrackEvent);

      const remoteEvents = events.filter(
        (event) => (event as { type: string }).type === "remote_stream",
      ) as Array<{ type: "remote_stream"; stream: FakeMediaStream }>;
      expect(remoteEvents).toHaveLength(2);
      expect(remoteEvents[1]?.stream).not.toBe(remoteEvents[0]?.stream);
      expect(remoteEvents[1]?.stream.getTracks()).toEqual([next.track]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("combines audio and inactive incoming video tracks", async () => {
    vi.stubGlobal("MediaStream", FakeMediaStream);
    try {
      const f = setup();
      f.setState({ phase: "incoming", callId: "c1", peerId: "bob" });
      await f.media.handleSignal({
        kind: "invite",
        callId: "c1",
        peerId: "bob",
        plaintext: videoOfferBytes,
      });
      expect(await f.media.acceptCall({ video: false })).toEqual({ ok: true });
      const events: unknown[] = [];
      f.media.subscribe((event) => events.push(event));
      const audio = new FakeStream("audio");
      const video = new FakeStream("video");

      f.pc.ontrack?.({
        track: audio.track,
        streams: [audio],
      } as unknown as RTCTrackEvent);
      f.pc.ontrack?.({
        track: video.track,
        streams: [video],
      } as unknown as RTCTrackEvent);

      const remoteEvents = events.filter(
        (event) => (event as { type: string }).type === "remote_stream",
      ) as Array<{ type: "remote_stream"; stream: FakeMediaStream }>;
      expect(remoteEvents).toHaveLength(1);
      expect(remoteEvents[0]?.stream.getTracks()).toEqual([
        audio.track,
        video.track,
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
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
  it("restarts ICE after a connected caller fails and cancels on recovery", async () => {
    vi.useFakeTimers();
    const f = setup();
    await f.media.startCall("bob");
    f.pc.state("connected");
    f.pc.state("failed");
    await vi.advanceTimersByTimeAsync(0);
    const restart = f.frames
      .filter((frame) => frame.kind === "ice")
      .map((frame) => decodeCallEnvelope(frame.bytes, "ice"));
    expect(restart).toContainEqual({ v: 1, type: "restart_offer", n: 1, sdp });
    expect(f.pc.offers.at(-1)).toEqual({ iceRestart: true });
    expect(f.calls.hangUp).not.toHaveBeenCalled();
    f.pc.state("connected");
    await vi.advanceTimersByTimeAsync(14_000);
    expect(
      f.frames.filter(
        (frame) =>
          decodeCallEnvelope(frame.bytes, "ice")?.type === "restart_offer",
      ),
    ).toHaveLength(1);
    f.media.dispose();
    vi.useRealTimers();
  });
  it("retries a restart whose signaling send fails", async () => {
    vi.useFakeTimers();
    const f = setup();
    await f.media.startCall("bob");
    f.pc.state("connected");
    f.calls.sendIce.mockImplementationOnce(() => ({
      ok: false,
      error: "not_connected",
    }));
    f.pc.state("failed");
    await vi.advanceTimersByTimeAsync(0);
    expect(
      f.frames.filter(
        (frame) =>
          decodeCallEnvelope(frame.bytes, "ice")?.type === "restart_offer",
      ),
    ).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(7000);
    expect(
      f.frames.filter(
        (frame) =>
          decodeCallEnvelope(frame.bytes, "ice")?.type === "restart_offer",
      ),
    ).toHaveLength(1);
    f.media.dispose();
    vi.useRealTimers();
  });
  it("sends restart candidates only after the restart offer", async () => {
    vi.useFakeTimers();
    const f = setup();
    await f.media.startCall("bob");
    f.pc.state("connected");
    f.pc.emitCandidateOnLocal = true;
    f.pc.state("failed");
    await vi.advanceTimersByTimeAsync(0);
    const iceTypes = f.frames
      .filter((frame) => frame.kind === "ice")
      .map((frame) => decodeCallEnvelope(frame.bytes, "ice")?.type);
    expect(iceTypes).toEqual(["restart_offer", "candidate"]);
    f.media.dispose();
    vi.useRealTimers();
  });
  it("waits three seconds after disconnect and cancels scheduled restarts on connect", async () => {
    vi.useFakeTimers();
    const f = setup();
    await f.media.startCall("bob");
    f.pc.state("connected");
    f.pc.state("disconnected");
    await vi.advanceTimersByTimeAsync(2999);
    expect(f.pc.offers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.pc.offers).toHaveLength(2);
    f.pc.state("connected");
    await vi.advanceTimersByTimeAsync(14_000);
    expect(f.pc.offers).toHaveLength(2);
    f.media.dispose();
    vi.useRealTimers();
  });
  it("answers only newer restart offers with the same number", async () => {
    const f = setup();
    f.setState({ phase: "incoming", callId: "c1", peerId: "bob" });
    await f.media.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: encodeCallEnvelope({ v: 1, type: "offer", sdp })!,
    });
    await f.media.acceptCall();
    const offer = (n: number) => ({
      kind: "ice" as const,
      callId: "c1",
      peerId: "bob",
      plaintext: encodeCallEnvelope({
        v: 1,
        type: "restart_offer" as const,
        n,
        sdp,
      })!,
    });
    await f.media.handleSignal(offer(4));
    await f.media.handleSignal(offer(4));
    await f.media.handleSignal(offer(3));
    const answers = f.frames
      .map((frame) => decodeCallEnvelope(frame.bytes, "ice"))
      .filter((env) => env?.type === "restart_answer");
    expect(answers).toEqual([{ v: 1, type: "restart_answer", n: 4, sdp }]);
  });
  it("ignores restart answers whose number does not match the last offer", async () => {
    vi.useFakeTimers();
    const f = setup();
    await f.media.startCall("bob");
    f.pc.state("connected");
    f.pc.state("failed");
    await vi.advanceTimersByTimeAsync(0);
    await f.media.handleSignal({
      kind: "ice",
      callId: "c1",
      peerId: "bob",
      plaintext: encodeCallEnvelope({
        v: 1,
        type: "restart_answer",
        n: 2,
        sdp,
      })!,
    });
    expect(f.pc.remote).toHaveLength(0);
    f.media.dispose();
    vi.useRealTimers();
  });
  it("resets the local candidate limit for each restart", async () => {
    vi.useFakeTimers();
    const f = setup();
    await f.media.startCall("bob");
    f.pc.state("connected");
    for (let i = 0; i < CALL_MAX_LOCAL_CANDIDATES; i++)
      f.pc.ice(`candidate:${i + 1}`);
    expect(
      f.frames.filter(
        (frame) => decodeCallEnvelope(frame.bytes, "ice")?.type === "candidate",
      ),
    ).toHaveLength(CALL_MAX_LOCAL_CANDIDATES);
    f.pc.state("failed");
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < CALL_MAX_LOCAL_CANDIDATES + 1; i++)
      f.pc.ice(`candidate:${i + 30}`);
    expect(
      f.frames.filter(
        (frame) => decodeCallEnvelope(frame.bytes, "ice")?.type === "candidate",
      ),
    ).toHaveLength(CALL_MAX_LOCAL_CANDIDATES * 2);
    f.media.dispose();
    vi.useRealTimers();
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
  it("emits muted false when a new call clears a muted state", async () => {
    const f = setup();
    await f.media.startCall("bob");
    const events: unknown[] = [];
    f.media.subscribe((event) => events.push(event));
    f.media.setMuted(true);
    f.setState({
      phase: "ended",
      callId: "c1",
      peerId: "bob",
      reason: "completed",
    });
    f.setState({ phase: "idle" });
    const beforeNewCall = events.length;
    await f.media.startCall("bob");
    expect(events.slice(beforeNewCall)).toEqual([
      { type: "muted", muted: false },
    ]);
    expect(f.media.isMuted()).toBe(false);
    expect(f.stream.track.enabled).toBe(true);
  });
  it("does not emit a muted event when a new call starts unmuted", async () => {
    const f = setup();
    await f.media.startCall("bob");
    const events: unknown[] = [];
    f.media.subscribe((event) => events.push(event));
    f.setState({
      phase: "ended",
      callId: "c1",
      peerId: "bob",
      reason: "completed",
    });
    f.setState({ phase: "idle" });
    await f.media.startCall("bob");
    expect(
      events.filter((event) => (event as { type?: string }).type === "muted"),
    ).toEqual([]);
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
    await f.media.handleSignal({
      kind: "ice",
      callId: "c1",
      peerId: "bob",
      plaintext: bytes,
    });
    expect(f.pc.added).toHaveLength(1);
  });
  it("hangs up and closes media when the automaton refuses accept", async () => {
    const f = setup();
    f.setState({ phase: "incoming", callId: "c1", peerId: "bob" });
    await f.media.handleSignal({
      kind: "invite",
      callId: "c1",
      peerId: "bob",
      plaintext: offerBytes,
    });
    f.calls.accept.mockReturnValueOnce({ ok: false, error: "not_connected" });
    expect(await f.media.acceptCall()).toEqual({
      ok: false,
      error: "not_connected",
    });
    expect(f.calls.hangUp).toHaveBeenCalledTimes(1);
    expect(f.pc.closed).toBe(1);
    expect(f.stream.track.stops).toBe(1);
  });
  it("limits queued remote candidates to 50", async () => {
    const f = setup();
    await f.media.startCall("bob");
    let resolve!: () => void;
    f.pc.setRemoteDescription = () =>
      new Promise<void>((r) => {
        resolve = r;
      });
    const answer = f.media.handleSignal({
      kind: "accept",
      callId: "c1",
      peerId: "bob",
      plaintext: encodeCallEnvelope({ v: 1, type: "answer", sdp })!,
    });
    await Promise.resolve();
    for (let i = 0; i < 60; i++) {
      const plaintext = encodeCallEnvelope({
        v: 1,
        type: "candidate",
        candidate: {
          candidate: `candidate:${i}`,
          sdpMid: null,
          sdpMLineIndex: null,
          usernameFragment: null,
        },
      })!;
      await f.media.handleSignal({
        kind: "ice",
        callId: "c1",
        peerId: "bob",
        plaintext,
      });
    }
    expect(f.pc.added).toHaveLength(0);
    resolve();
    await answer;
    expect(f.pc.added).toHaveLength(50);
    expect(f.pc.added.map((candidate) => candidate.candidate)).toEqual(
      Array.from({ length: 50 }, (_, i) => `candidate:${i}`),
    );
  });
});

describe("CallMedia with real call machines", () => {
  it("completes a call between two real machines", async () => {
    const p = setupRealPair();
    try {
      expect(await p.aliceMedia.startCall(bobId)).toEqual({ ok: true });
      await waitForRelay();
      expect(p.bobMachine.getState().phase).toBe("incoming");
      expect(p.bobGetUserMedia).not.toHaveBeenCalled();
      expect(await p.bobMedia.acceptCall()).toEqual({ ok: true });
      await waitForRelay();
      expect(p.aliceMachine.getState().phase).toBe("connecting");
      expect(p.alicePc.remote[0]?.type).toBe("answer");
      expect(p.bobPc.remote[0]?.type).toBe("offer");
      p.alicePc.ice("candidate:1 1 udp 1 1.1.1.1 1 typ host");
      p.bobPc.ice("candidate:2 1 udp 1 2.2.2.2 1 typ host");
      await waitForRelay();
      expect(p.alicePc.added).toHaveLength(1);
      expect(p.bobPc.added).toHaveLength(1);
      p.alicePc.state("connected");
      p.bobPc.state("connected");
      expect(p.aliceMachine.getState().phase).toBe("active");
      expect(p.bobMachine.getState().phase).toBe("active");
      p.aliceMachine.hangUp();
      await waitForRelay();
      expect(p.bobMachine.getState()).toMatchObject({
        phase: "ended",
        reason: "completed",
      });
      expect(p.alicePc.closed).toBeGreaterThan(0);
      expect(p.bobPc.closed).toBeGreaterThan(0);
      expect(p.aliceStream.track.stops).toBe(1);
      expect(p.bobStream.track.stops).toBe(1);
    } finally {
      p.dispose();
    }
  });
  it("delivers candidates gathered before accept only after accept", async () => {
    const p = setupRealPair();
    try {
      expect(await p.aliceMedia.startCall(bobId)).toEqual({ ok: true });
      await waitForRelay();
      p.alicePc.ice("candidate:before-accept");
      await waitForRelay();
      expect(p.aliceFrames.filter((kind) => kind === "ice")).toHaveLength(0);
      expect(await p.bobMedia.acceptCall()).toEqual({ ok: true });
      await waitForRelay();
      expect(p.aliceFrames.filter((kind) => kind === "ice")).toHaveLength(1);
      await waitForRelay();
      expect(p.bobPc.added).toHaveLength(1);
    } finally {
      p.dispose();
    }
  });
  it("caller sees rejected when the callee denies the microphone", async () => {
    const p = setupRealPair(async () => {
      throw Object.assign(new Error(), { name: "NotAllowedError" });
    });
    try {
      expect(await p.aliceMedia.startCall(bobId)).toEqual({ ok: true });
      await waitForRelay();
      expect(await p.bobMedia.acceptCall()).toEqual({
        ok: false,
        error: "mic_denied",
      });
      await waitForRelay();
      expect(p.bobMachine.getState().phase).toBe("idle");
      expect(p.aliceMachine.getState()).toMatchObject({
        phase: "ended",
        reason: "rejected",
      });
      expect(p.alicePc.closed).toBeGreaterThan(0);
      expect(p.aliceStream.track.stops).toBe(1);
    } finally {
      p.dispose();
    }
  });
});
