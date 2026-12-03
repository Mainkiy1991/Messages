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
} from "./call-config.js";
import {
  CALL_SIGNAL_EXPECTED,
  decodeCallEnvelope,
  encodeCallEnvelope,
} from "./call-envelope.js";

export type CallMediaError =
  | "unsupported"
  | "mic_denied"
  | "mic_unavailable"
  | "bad_signal"
  | "negotiation_failed"
  | "ice_failed"
  | "aborted";
export type CallMediaEvent =
  | { type: "remote_stream"; stream: MediaStream }
  | { type: "error"; error: CallMediaError; callId: string | null }
  | { type: "muted"; muted: boolean };
export type CallMediaSignal = {
  kind: CallSignalKind;
  callId: string;
  peerId: string;
  plaintext: Uint8Array;
};
export type CallMediaDeps = {
  calls: Pick<
    CallMachine,
    "getState" | "start" | "accept" | "hangUp" | "sendIce" | "markConnected"
  >;
  getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>;
  createPeerConnection?: (config: RTCConfiguration) => RTCPeerConnection;
  rtcConfig?: RTCConfiguration;
};
type Session = {
  pc: RTCPeerConnection | null;
  stream: MediaStream | null;
  callId: string | null;
  role: "caller" | "callee";
  remoteReady: boolean;
  pendingRemote: RTCIceCandidateInit[];
  pendingLocal: Uint8Array[];
  sentCandidates: number;
  connectedReported: boolean;
  closed: boolean;
  remoteStreams: Set<MediaStream>;
};
const ok = { ok: true } as const;

export class CallMedia {
  private session: Session | null = null;
  private incomingOffer: { callId: string; sdp: string } | null = null;
  private muted = false;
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
  private newSession(role: Session["role"], callId: string | null): Session {
    if (this.muted) {
      this.muted = false;
      this.emit({ type: "muted", muted: false });
    }
    const session: Session = {
      pc: null,
      stream: null,
      callId,
      role,
      remoteReady: false,
      pendingRemote: [],
      pendingLocal: [],
      sentCandidates: 0,
      connectedReported: false,
      closed: false,
      remoteStreams: new Set(),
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
    if (this.session === s) this.session = null;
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
      if (s.callId && this.canSendIce(s)) this.sendCandidate(s, envelope);
      else s.pendingLocal.push(envelope);
    };
    pc.ontrack = (event) => {
      const stream = event.streams?.[0];
      if (stream && !s.remoteStreams.has(stream)) {
        s.remoteStreams.add(stream);
        this.emit({ type: "remote_stream", stream });
      }
    };
    pc.onconnectionstatechange = () => {
      if (s.closed || this.session !== s) return;
      if (pc.connectionState === "connected" && !s.connectedReported) {
        s.connectedReported = true;
        this.deps.calls.markConnected();
      } else if (pc.connectionState === "failed") this.fail("ice_failed", s);
    };
    return pc;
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
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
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
      const result = await this.deps.calls.start(peerId, new Uint8Array(bytes));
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
  async acceptCall(): Promise<
    { ok: true } | { ok: false; error: CallError | CallMediaError }
  > {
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
    try {
      const pc = this.makePc(s);
      for (const track of stream.getTracks()) pc.addTrack(track, stream);
      await pc.setRemoteDescription({ type: "offer", sdp: offer.sdp });
      s.remoteReady = true;
      await this.flushRemote(s);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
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
  async handleSignal(signal: CallMediaSignal): Promise<void> {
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
      if (!env || env.type !== "candidate") return;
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
      return;
    }
    if (
      state.phase === "outgoing" &&
      this.session?.role === "caller" &&
      this.session.callId === null
    )
      this.session.callId = state.callId;
    if (state.phase === "connecting" || state.phase === "active") {
      if (this.incomingOffer?.callId === state.callId)
        this.incomingOffer = null;
      if (this.session?.callId && this.session.callId !== state.callId)
        this.closeSession();
      else if (this.session?.callId === state.callId)
        this.flushLocal(this.session);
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
  dispose() {
    this.disposed = true;
    this.closeSession();
    this.incomingOffer = null;
    this.listeners.clear();
  }
}
