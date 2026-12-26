import type { CallSignalKind } from "@messages/crypto";
import {
  type CallError,
  type CallMachine,
  type CallState,
} from "./call-machine.js";
import {
  CALL_MAX_LOCAL_CANDIDATES,
  CALL_MIC_CONSTRAINTS,
  CALL_RTC_CONFIG,
  CALL_VIDEO_CONSTRAINTS,
  CALL_VIDEO_MAX_BITRATE,
  CALL_VIDEO_MAX_FRAMERATE,
} from "./call-config.js";
import {
  CALL_SIGNAL_EXPECTED,
  decodeCallEnvelope,
  encodeCallEnvelope,
} from "./call-envelope.js";
import { applyVideoCodecPreferences } from "./call-video.js";

export type CallMediaError =
  | "unsupported"
  | "mic_denied"
  | "mic_unavailable"
  | "camera_denied"
  | "camera_unavailable"
  | "bad_signal"
  | "negotiation_failed"
  | "ice_failed"
  | "aborted";
export type CallMediaEvent =
  | { type: "remote_stream"; stream: MediaStream }
  | { type: "error"; error: CallMediaError; callId: string | null }
  | { type: "muted"; muted: boolean }
  | { type: "local_video"; stream: MediaStream | null }
  | { type: "camera"; enabled: boolean }
  | { type: "remote_video"; active: boolean }
  | { type: "video_declined" };
export type CallMediaSignal = {
  kind: CallSignalKind;
  callId: string;
  peerId: string;
  plaintext: Uint8Array;
};
export type CallMediaDeps = {
  calls: Pick<
    CallMachine,
    | "getState"
    | "start"
    | "accept"
    | "hangUp"
    | "sendIce"
    | "markConnected"
    | "peerConnectionState"
  >;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>;
  createPeerConnection?: (config: RTCConfiguration) => RTCPeerConnection;
  rtcConfig?: RTCConfiguration;
};
type Session = {
  pc: RTCPeerConnection | null;
  stream: MediaStream | null;
  videoStream: MediaStream | null;
  videoSender: RTCRtpSender | null;
  videoTransceiver: RTCRtpTransceiver | null;
  videoNegotiated: boolean;
  cameraEnabled: boolean;
  cameraOperation: Promise<void>;
  callId: string | null;
  role: "caller" | "callee";
  remoteReady: boolean;
  pendingRemote: RTCIceCandidateInit[];
  pendingLocal: Uint8Array[];
  sentCandidates: number;
  connectedReported: boolean;
  closed: boolean;
  remoteStream: MediaStream | null;
  remoteVideoListeners: Map<
    MediaStreamTrack,
    { mute: () => void; unmute: () => void }
  >;
  remoteVideoTimer: ReturnType<typeof setInterval> | null;
  remoteVideoFrames: number | null;
  remoteVideoStaleChecks: number;
  remoteVideoMuted: boolean;
  remoteVideoActive: boolean;
  restartTimer: ReturnType<typeof setTimeout> | null;
  restartN: number;
  lastRestartAt: number;
  lastOfferN: number;
  lastRemoteN: number;
  localSignalSent: boolean;
  signalQueue: Promise<void>;
};
const ok = { ok: true } as const;

export class CallMedia {
  private session: Session | null = null;
  private incomingOffer: { callId: string; sdp: string } | null = null;
  private muted = false;
  private incomingVideo = false;
  private disposed = false;
  private readonly listeners = new Set<(event: CallMediaEvent) => void>();
  constructor(private readonly deps: CallMediaDeps) {}
  subscribe(listener: (event: CallMediaEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: CallMediaEvent) {
    for (const listener of this.listeners) listener(event);
  }
  private mediaError(error: unknown): CallMediaError {
    if (
      error instanceof Error &&
      (error.name === "NotAllowedError" || error.name === "SecurityError")
    )
      return "mic_denied";
    if (error instanceof Error && error.message === "unsupported")
      return "unsupported";
    return "mic_unavailable";
  }
  private cameraError(error: unknown): CallMediaError {
    if (
      error instanceof Error &&
      (error.name === "NotAllowedError" || error.name === "SecurityError")
    )
      return "camera_denied";
    if (error instanceof Error && error.message === "unsupported")
      return "camera_unavailable";
    return "camera_unavailable";
  }
  private async microphone(): Promise<MediaStream> {
    if (this.deps.getUserMedia)
      return this.deps.getUserMedia(CALL_MIC_CONSTRAINTS);
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    )
      throw new Error("unsupported");
    return navigator.mediaDevices.getUserMedia(CALL_MIC_CONSTRAINTS);
  }
  private async camera(): Promise<MediaStream> {
    if (this.deps.getUserMedia)
      return this.deps.getUserMedia(CALL_VIDEO_CONSTRAINTS);
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    )
      throw new Error("unsupported");
    return navigator.mediaDevices.getUserMedia(CALL_VIDEO_CONSTRAINTS);
  }
  private newSession(role: Session["role"], callId: string | null): Session {
    if (this.muted) {
      this.muted = false;
      this.emit({ type: "muted", muted: false });
    }
    const session: Session = {
      pc: null,
      stream: null,
      videoStream: null,
      videoSender: null,
      videoTransceiver: null,
      videoNegotiated: false,
      cameraEnabled: false,
      cameraOperation: Promise.resolve(),
      callId,
      role,
      remoteReady: false,
      pendingRemote: [],
      pendingLocal: [],
      sentCandidates: 0,
      connectedReported: false,
      closed: false,
      remoteStream: null,
      remoteVideoListeners: new Map(),
      remoteVideoTimer: null,
      remoteVideoFrames: null,
      remoteVideoStaleChecks: 0,
      remoteVideoMuted: false,
      remoteVideoActive: false,
      restartTimer: null,
      restartN: 0,
      lastRestartAt: Number.NEGATIVE_INFINITY,
      lastOfferN: 0,
      lastRemoteN: 0,
      localSignalSent: false,
      signalQueue: Promise.resolve(),
    };
    this.session = session;
    return session;
  }
  private currentSession() {
    return this.session;
  }
  private belongsToCall(
    state: CallState,
    callId: string | null,
    phase: "incoming",
  ) {
    return state.phase === phase && state.callId === callId;
  }
  private stopStream(stream: MediaStream | null) {
    for (const track of stream?.getTracks() ?? []) {
      try {
        track.stop();
      } catch {
        /* ignored */
      }
    }
  }
  private closeSession(s = this.session) {
    if (!s) return;
    s.closed = true;
    this.clearRestartTimer(s);
    this.stopRemoteVideoPolling(s);
    for (const [track, listeners] of s.remoteVideoListeners) {
      track.removeEventListener("mute", listeners.mute);
      track.removeEventListener("unmute", listeners.unmute);
    }
    s.remoteVideoListeners.clear();
    if (s.pc) {
      s.pc.onicecandidate = null;
      s.pc.ontrack = null;
      s.pc.onconnectionstatechange = null;
      try {
        s.pc.close();
      } catch {
        /* ignored */
      }
    }
    this.stopStream(s.stream);
    this.stopStream(s.videoStream);
    s.videoStream = null;
    s.videoSender = null;
    s.videoTransceiver = null;
    s.videoNegotiated = false;
    s.cameraEnabled = false;
    s.remoteStream = null;
    if (this.session === s) this.session = null;
  }
  private stopRemoteVideoPolling(s: Session) {
    if (s.remoteVideoTimer !== null) {
      clearInterval(s.remoteVideoTimer);
      s.remoteVideoTimer = null;
    }
  }
  private emitRemoteVideoState(s: Session) {
    const active = !s.remoteVideoMuted && s.remoteVideoStaleChecks < 2;
    if (active === s.remoteVideoActive) return;
    s.remoteVideoActive = active;
    this.emit({ type: "remote_video", active });
  }
  private startRemoteVideoPolling(s: Session) {
    if (s.remoteVideoTimer !== null || typeof s.pc?.getStats !== "function")
      return;
    s.remoteVideoTimer = setInterval(() => {
      if (s.closed || this.session !== s || !s.pc) return;
      void s.pc
        .getStats()
        .then((report) => {
          if (s.closed || this.session !== s) return;
          let framesDecoded: number | null = null;
          for (const stat of report.values()) {
            if (
              stat.type === "inbound-rtp" &&
              "kind" in stat &&
              stat.kind === "video" &&
              "framesDecoded" in stat &&
              typeof stat.framesDecoded === "number"
            ) {
              framesDecoded = stat.framesDecoded;
              break;
            }
          }
          if (framesDecoded === null) return;
          if (
            s.remoteVideoFrames === null ||
            framesDecoded > s.remoteVideoFrames
          ) {
            s.remoteVideoFrames = framesDecoded;
            s.remoteVideoStaleChecks = 0;
          } else {
            s.remoteVideoStaleChecks++;
          }
          this.emitRemoteVideoState(s);
        })
        .catch(() => undefined);
    }, 1000);
  }
  private makePc(s: Session): RTCPeerConnection {
    if (this.disposed) throw new Error("unsupported");
    const pc = this.deps.createPeerConnection
      ? this.deps.createPeerConnection(this.deps.rtcConfig ?? CALL_RTC_CONFIG)
      : typeof RTCPeerConnection === "undefined"
        ? null
        : new RTCPeerConnection(this.deps.rtcConfig ?? CALL_RTC_CONFIG);
    if (!pc) throw new Error("unsupported");
    s.pc = pc;
    pc.onicecandidate = (event) => {
      if (
        !event.candidate ||
        s.closed ||
        s.sentCandidates + s.pendingLocal.length >= CALL_MAX_LOCAL_CANDIDATES
      )
        return;
      const raw = event.candidate.toJSON?.() ?? event.candidate;
      if (!raw.candidate) return;
      const envelope = encodeCallEnvelope({
        v: 1,
        type: "candidate",
        candidate: {
          candidate: raw.candidate,
          sdpMid: raw.sdpMid ?? null,
          sdpMLineIndex: raw.sdpMLineIndex ?? null,
          usernameFragment: raw.usernameFragment ?? null,
        },
      });
      if (!envelope) return;
      if (s.localSignalSent && s.callId && this.canSendIce(s))
        this.sendCandidate(s, envelope);
      else s.pendingLocal.push(envelope);
    };
    pc.ontrack = (event) => {
      const track = event.track;
      if (track) {
        const remoteStream = s.remoteStream ?? new MediaStream();
        if (!s.remoteStream) {
          s.remoteStream = remoteStream;
          this.emit({ type: "remote_stream", stream: remoteStream });
        }
        if (!remoteStream.getTracks().includes(track))
          remoteStream.addTrack(track);
      }
      if (!track || track.kind !== "video" || s.remoteVideoListeners.has(track))
        return;
      const mute = () => {
        s.remoteVideoMuted = true;
        this.emitRemoteVideoState(s);
      };
      const unmute = () => {
        s.remoteVideoMuted = false;
        this.emitRemoteVideoState(s);
      };
      s.remoteVideoListeners.set(track, { mute, unmute });
      track.addEventListener("mute", mute);
      track.addEventListener("unmute", unmute);
      s.remoteVideoMuted = track.muted;
      s.remoteVideoActive = !track.muted;
      this.emit({ type: "remote_video", active: s.remoteVideoActive });
      this.startRemoteVideoPolling(s);
    };
    pc.onconnectionstatechange = () => {
      if (s.closed || this.session !== s) return;
      this.deps.calls.peerConnectionState?.(pc.connectionState);
      if (pc.connectionState === "connected") this.clearRestartTimer(s);
      if (pc.connectionState === "connected" && !s.connectedReported) {
        s.connectedReported = true;
        this.applySenderPreferences(s);
        this.deps.calls.markConnected();
      } else if (pc.connectionState === "failed") {
        if (s.connectedReported) this.scheduleRestart(s, 0);
        else this.fail("ice_failed", s);
      } else if (pc.connectionState === "disconnected" && s.connectedReported) {
        this.scheduleRestart(s, 3000);
      }
    };
    return pc;
  }
  private applySenderPreferences(s: Session) {
    const senders = s.pc?.getSenders?.() ?? [];
    for (const sender of senders) {
      const kind = sender.track?.kind;
      if (kind !== "audio" && kind !== "video") continue;
      try {
        const parameters = sender.getParameters();
        const encoding = parameters.encodings?.[0];
        if (!encoding) continue;
        if (kind === "audio") {
          encoding.priority = "high";
          encoding.networkPriority = "high";
        } else {
          encoding.maxBitrate = CALL_VIDEO_MAX_BITRATE;
          encoding.maxFramerate = CALL_VIDEO_MAX_FRAMERATE;
        }
        void sender.setParameters(parameters).catch(() => undefined);
      } catch {
        // Sender parameter support varies by browser.
      }
    }
  }
  private videoTransceiver(pc: RTCPeerConnection) {
    return (
      pc
        .getTransceivers()
        .find(
          (transceiver) =>
            transceiver.receiver.track.kind === "video" ||
            transceiver.sender.track?.kind === "video",
        ) ?? null
    );
  }
  private stopLocalVideo(s: Session, negotiated = true) {
    const track = s.videoStream?.getVideoTracks()[0] ?? null;
    this.stopStream(s.videoStream);
    s.videoStream = null;
    s.cameraEnabled = false;
    s.videoNegotiated = negotiated;
    void s.videoSender?.replaceTrack(null).catch(() => undefined);
    if (track) this.emit({ type: "local_video", stream: null });
    this.emit({ type: "camera", enabled: false });
  }
  private async addVideo(
    s: Session,
    pc: RTCPeerConnection,
  ): Promise<CallMediaError | null> {
    let stream: MediaStream;
    try {
      stream = await this.camera();
    } catch (error) {
      return this.cameraError(error);
    }
    if (this.currentSession() !== s) {
      this.stopStream(stream);
      return "aborted";
    }
    const track = stream.getVideoTracks()[0];
    if (!track) {
      this.stopStream(stream);
      return "camera_unavailable";
    }
    try {
      s.videoStream = stream;
      s.videoSender = pc.addTrack(track, stream);
      s.videoTransceiver = this.videoTransceiver(pc);
      s.cameraEnabled = true;
      s.videoNegotiated = true;
      applyVideoCodecPreferences(s.videoTransceiver!);
      this.emit({ type: "local_video", stream });
      this.emit({ type: "camera", enabled: true });
      return null;
    } catch {
      this.stopStream(stream);
      s.videoStream = null;
      s.videoSender = null;
      s.videoTransceiver = null;
      s.cameraEnabled = false;
      s.videoNegotiated = false;
      return "camera_unavailable";
    }
  }
  private incomingVideoFrom(sdp: string) {
    return /^m=video ([1-9]\d*)(?: |$)/m.test(sdp);
  }
  incomingHasVideo() {
    return this.incomingVideo;
  }
  hasVideo() {
    return this.session?.videoNegotiated ?? false;
  }
  private canSendIce(s: Session) {
    const state = this.deps.calls.getState();
    return (
      (state.phase === "connecting" || state.phase === "active") &&
      state.callId === s.callId
    );
  }
  private sendCandidate(s: Session, bytes: Uint8Array) {
    if (this.deps.calls.sendIce(bytes).ok) s.sentCandidates++;
  }
  private flushLocal(s: Session) {
    const pending = s.pendingLocal.splice(0);
    for (const bytes of pending) {
      if (s.sentCandidates >= CALL_MAX_LOCAL_CANDIDATES) break;
      this.sendCandidate(s, bytes);
    }
  }
  private setTimer(fn: () => void, delay: number) {
    return (this.deps.setTimer ?? setTimeout)(fn, delay);
  }
  private clearRestartTimer(s: Session) {
    if (s.restartTimer !== null)
      (this.deps.clearTimer ?? clearTimeout)(s.restartTimer);
    s.restartTimer = null;
  }
  private scheduleRestart(s: Session, delay: number) {
    if (
      s.closed ||
      this.session !== s ||
      s.role !== "caller" ||
      !s.connectedReported
    )
      return;
    this.clearRestartTimer(s);
    const elapsed = Date.now() - s.lastRestartAt;
    const wait = Math.max(delay, 3000 - elapsed, 0);
    s.restartTimer = this.setTimer(() => {
      s.restartTimer = null;
      void this.restart(s);
    }, wait);
  }
  restartAfterResume() {
    const s = this.session;
    if (
      s?.role === "caller" &&
      s.connectedReported &&
      s.pc?.connectionState !== "connected"
    )
      this.scheduleRestart(s, 0);
  }
  private async restart(s: Session) {
    if (
      s.closed ||
      this.session !== s ||
      s.role !== "caller" ||
      !s.pc ||
      s.pc.connectionState === "connected"
    )
      return;
    s.lastRestartAt = Date.now();
    if (s.restartN >= 1000) return;
    const n = ++s.restartN;
    try {
      s.localSignalSent = false;
      s.pendingLocal = [];
      s.sentCandidates = 0;
      const offer = await s.pc.createOffer({ iceRestart: true });
      await s.pc.setLocalDescription(offer);
      if (s.closed || this.session !== s) return;
      const bytes = encodeCallEnvelope({
        v: 1,
        type: "restart_offer",
        n,
        sdp: s.pc.localDescription?.sdp ?? offer.sdp ?? "",
      });
      if (!bytes || !this.deps.calls.sendIce(bytes).ok)
        throw new Error("restart send failed");
      s.lastOfferN = n;
      s.localSignalSent = true;
      this.flushLocal(s);
    } catch {
      // Retry on the regular interval; a transient signaling or SDP failure is recoverable.
    }
    if ((s.pc as RTCPeerConnection | null)?.connectionState !== "connected")
      this.scheduleRestart(s, 7000);
  }
  private async flushRemote(s: Session) {
    const pending = s.pendingRemote.splice(0);
    for (const candidate of pending) {
      if (this.session !== s) return;
      try {
        await s.pc?.addIceCandidate(candidate);
      } catch {
        /* ignored */
      }
    }
  }
  async startCall(
    peerId: string,
    options?: { video?: boolean },
  ): Promise<{ ok: true } | { ok: false; error: CallError | CallMediaError }> {
    if (
      this.session ||
      !["idle", "ended"].includes(this.deps.calls.getState().phase)
    )
      return { ok: false, error: "already_in_call" };
    const s = this.newSession("caller", null);
    let stream: MediaStream;
    try {
      stream = await this.microphone();
    } catch (error) {
      this.closeSession(s);
      return { ok: false, error: this.mediaError(error) };
    }
    s.stream = stream;
    for (const track of stream.getTracks()) track.enabled = true;
    if (this.session !== s) {
      this.stopStream(stream);
      return { ok: false, error: "aborted" };
    }
    try {
      const pc = this.makePc(s);
      for (const track of stream.getTracks()) pc.addTrack(track, stream);
      if (options?.video) {
        const cameraFailure = await this.addVideo(s, pc);
        if (cameraFailure) {
          this.closeSession(s);
          return { ok: false, error: cameraFailure };
        }
      }
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.applySenderPreferences(s);
      if (this.session !== s) {
        this.closeSession(s);
        return { ok: false, error: "aborted" };
      }
      const bytes = encodeCallEnvelope({
        v: 1,
        type: "offer",
        sdp: pc.localDescription?.sdp ?? offer.sdp ?? "",
      });
      if (!bytes) {
        this.closeSession(s);
        return { ok: false, error: "too_large" };
      }
      const result = await this.deps.calls.start(
        peerId,
        new Uint8Array(bytes),
        options?.video ? "video" : "audio",
      );
      if (!result.ok) {
        this.closeSession(s);
        return result;
      }
      return ok;
    } catch (error) {
      const failure =
        error instanceof Error && error.message === "unsupported"
          ? "unsupported"
          : "negotiation_failed";
      this.closeSession(s);
      return { ok: false, error: failure };
    }
  }
  async acceptCall(options?: {
    video?: boolean;
  }): Promise<{ ok: true } | { ok: false; error: CallError | CallMediaError }> {
    const state = this.deps.calls.getState(),
      offer = this.incomingOffer;
    if (state.phase !== "incoming" || !offer || offer.callId !== state.callId)
      return { ok: false, error: "wrong_state" };
    if (this.session) return { ok: false, error: "already_in_call" };
    const s = this.newSession("callee", state.callId);
    let stream: MediaStream;
    try {
      stream = await this.microphone();
    } catch (error) {
      this.closeSession(s);
      this.deps.calls.hangUp();
      return { ok: false, error: this.mediaError(error) };
    }
    s.stream = stream;
    for (const track of stream.getTracks()) track.enabled = true;
    const now = this.deps.calls.getState();
    if (
      this.currentSession() !== s ||
      !this.belongsToCall(now, s.callId, "incoming")
    ) {
      this.closeSession(s);
      return { ok: false, error: "aborted" };
    }
    const offerHasVideo = this.incomingVideoFrom(offer.sdp);
    try {
      const pc = this.makePc(s);
      for (const track of stream.getTracks()) pc.addTrack(track, stream);
      if (offerHasVideo) {
        if (options?.video) {
          const cameraFailure = await this.addVideo(s, pc);
          if (cameraFailure) {
            this.closeSession(s);
            return { ok: false, error: cameraFailure };
          }
        }
      }
      await pc.setRemoteDescription({ type: "offer", sdp: offer.sdp });
      if (offerHasVideo && !options?.video) {
        const transceiver = this.videoTransceiver(pc);
        if (transceiver) {
          transceiver.direction = "inactive";
          s.videoTransceiver = transceiver;
        }
      } else if (offerHasVideo) {
        s.videoTransceiver = this.videoTransceiver(pc);
        applyVideoCodecPreferences(s.videoTransceiver!);
      }
      s.remoteReady = true;
      await this.flushRemote(s);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.applySenderPreferences(s);
      const latest = this.deps.calls.getState();
      if (
        this.currentSession() !== s ||
        !this.belongsToCall(latest, s.callId, "incoming")
      ) {
        this.closeSession(s);
        return { ok: false, error: "aborted" };
      }
      const bytes = encodeCallEnvelope({
        v: 1,
        type: "answer",
        sdp: pc.localDescription?.sdp ?? answer.sdp ?? "",
      });
      if (!bytes) {
        this.deps.calls.hangUp();
        this.closeSession(s);
        return { ok: false, error: "too_large" };
      }
      const result = this.deps.calls.accept(new Uint8Array(bytes));
      if (!result.ok) {
        this.deps.calls.hangUp();
        this.closeSession(s);
        return result;
      }
      return ok;
    } catch (error) {
      this.deps.calls.hangUp();
      this.closeSession(s);
      return {
        ok: false,
        error:
          error instanceof Error && error.message === "unsupported"
            ? "unsupported"
            : "negotiation_failed",
      };
    }
  }
  handleSignal(signal: CallMediaSignal): Promise<void> {
    const s = this.session;
    if (signal.kind !== "ice" || !s || s.callId !== signal.callId)
      return this.handleSignalNow(signal);
    const next = s.signalQueue.then(() => this.handleSignalNow(signal));
    s.signalQueue = next.catch(() => undefined);
    return next;
  }
  private async handleSignalNow(signal: CallMediaSignal): Promise<void> {
    if (signal.kind === "invite") {
      const env = decodeCallEnvelope(
        signal.plaintext,
        CALL_SIGNAL_EXPECTED.invite,
      );
      if (!env || env.type !== "offer") {
        this.emit({
          type: "error",
          error: "bad_signal",
          callId: signal.callId,
        });
        this.deps.calls.hangUp();
        return;
      }
      this.incomingOffer = { callId: signal.callId, sdp: env.sdp };
      this.incomingVideo = this.incomingVideoFrom(env.sdp);
      return;
    }
    const s = this.session;
    if (signal.kind === "accept") {
      if (!s || s.role !== "caller" || s.callId !== signal.callId || !s.pc)
        return;
      const env = decodeCallEnvelope(
        signal.plaintext,
        CALL_SIGNAL_EXPECTED.accept,
      );
      if (!env || env.type !== "answer") {
        this.fail("bad_signal", s);
        return;
      }
      try {
        await s.pc.setRemoteDescription({ type: "answer", sdp: env.sdp });
        if (this.currentSession() !== s) return;
        if (s.videoSender) {
          const direction = s.videoTransceiver?.currentDirection;
          if (direction !== "sendrecv" && direction !== "sendonly") {
            this.stopLocalVideo(s, false);
            this.stopRemoteVideoPolling(s);
            this.emit({ type: "video_declined" });
          } else {
            s.videoNegotiated = true;
          }
        }
        s.remoteReady = true;
        await this.flushRemote(s);
      } catch {
        this.fail("negotiation_failed", s);
      }
      return;
    }
    if (signal.kind === "ice" && s && s.callId === signal.callId && s.pc) {
      const env = decodeCallEnvelope(
        signal.plaintext,
        CALL_SIGNAL_EXPECTED.ice,
      );
      if (!env) return;
      if (
        env.type === "restart_offer" &&
        s.role === "callee" &&
        env.n > s.lastRemoteN
      ) {
        s.lastRemoteN = env.n;
        try {
          await s.pc.setRemoteDescription({ type: "offer", sdp: env.sdp });
          await this.flushRemote(s);
          s.localSignalSent = false;
          s.pendingLocal = [];
          s.sentCandidates = 0;
          const answer = await s.pc.createAnswer();
          await s.pc.setLocalDescription(answer);
          if (this.session !== s || s.closed) return;
          const bytes = encodeCallEnvelope({
            v: 1,
            type: "restart_answer",
            n: env.n,
            sdp: s.pc.localDescription?.sdp ?? answer.sdp ?? "",
          });
          if (!bytes || !this.deps.calls.sendIce(bytes).ok)
            throw new Error("restart answer send failed");
          s.localSignalSent = true;
          this.flushLocal(s);
        } catch {
          /* Retry when another restart offer arrives. */
        }
        return;
      }
      if (env.type === "restart_answer") {
        if (s.role !== "caller" || env.n !== s.lastOfferN) return;
        try {
          await s.pc.setRemoteDescription({ type: "answer", sdp: env.sdp });
        } catch {
          /* The next restart attempt will try again. */
        }
        return;
      }
      if (env.type !== "candidate") return;
      const candidate = env.candidate;
      if (!s.remoteReady) {
        if (s.pendingRemote.length < 50) s.pendingRemote.push(candidate);
      } else
        try {
          await s.pc.addIceCandidate(candidate);
        } catch {
          /* ignored */
        }
    }
  }
  handleStateChange(state: CallState) {
    if (state.phase === "idle" || state.phase === "ended") {
      this.closeSession();
      this.incomingOffer = null;
      this.incomingVideo = false;
      return;
    }
    if (
      state.phase === "outgoing" &&
      this.session?.role === "caller" &&
      this.session.callId === null
    ) {
      this.session.callId = state.callId;
      this.session.localSignalSent = true;
    }
    if (state.phase === "connecting" || state.phase === "active") {
      if (this.incomingOffer?.callId === state.callId)
        this.incomingOffer = null;
      if (this.session?.callId && this.session.callId !== state.callId)
        this.closeSession();
      else if (this.session?.callId === state.callId) {
        if (state.phase === "connecting" && this.session.role === "callee")
          this.session.localSignalSent = true;
        this.flushLocal(this.session);
      }
    }
  }
  private fail(error: CallMediaError, s: Session) {
    if (this.session !== s) return;
    this.emit({ type: "error", error, callId: s.callId });
    if (!this.deps.calls.hangUp()) this.closeSession(s);
  }
  setMuted(muted: boolean) {
    this.muted = muted;
    for (const track of this.session?.stream?.getTracks() ?? [])
      track.enabled = !muted;
    this.emit({ type: "muted", muted });
  }
  isMuted() {
    return this.muted;
  }
  async setCameraEnabled(
    enabled: boolean,
  ): Promise<
    { ok: true } | { ok: false; error: CallMediaError | "wrong_state" }
  > {
    const s = this.session;
    if (!s?.videoSender || !s.videoNegotiated)
      return { ok: false, error: "wrong_state" };
    const operation = s.cameraOperation.then(async () => {
      if (this.session !== s || !s.videoSender || !s.videoNegotiated)
        throw new Error("wrong_state");
      if (!enabled) {
        this.stopLocalVideo(s);
        return;
      }
      let stream: MediaStream;
      try {
        stream = await this.camera();
      } catch (error) {
        throw new Error(this.cameraError(error));
      }
      if (this.session !== s || !s.videoSender) {
        this.stopStream(stream);
        throw new Error("wrong_state");
      }
      const track = stream.getVideoTracks()[0];
      if (!track) {
        this.stopStream(stream);
        throw new Error("camera_unavailable");
      }
      try {
        await s.videoSender.replaceTrack(track);
        this.stopStream(s.videoStream);
        s.videoStream = stream;
        s.cameraEnabled = true;
        s.videoNegotiated = true;
        this.emit({ type: "local_video", stream });
        this.emit({ type: "camera", enabled: true });
      } catch {
        this.stopStream(stream);
        throw new Error("camera_unavailable");
      }
    });
    s.cameraOperation = operation.then(
      () => undefined,
      () => undefined,
    );
    try {
      await operation;
      return ok;
    } catch (error) {
      if (error instanceof Error && error.message === "wrong_state")
        return { ok: false, error: "wrong_state" };
      return {
        ok: false,
        error:
          error instanceof Error &&
          (error.message === "camera_denied" ||
            error.message === "camera_unavailable")
            ? error.message
            : "camera_unavailable",
      };
    }
  }
  isCameraEnabled() {
    return this.session?.cameraEnabled ?? false;
  }
  dispose() {
    this.disposed = true;
    this.closeSession();
    this.incomingOffer = null;
    this.listeners.clear();
  }
}
