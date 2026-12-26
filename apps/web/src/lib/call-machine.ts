import {
  CALL_SIGNAL_KINDS,
  CALL_SIGNAL_MAX_LENGTH,
  CALL_SIGNAL_MAX_PLAINTEXT_BYTES,
  decryptCallSignal,
  encryptCallSignal,
  newCallId,
  type CallSignalKind,
} from "@messages/crypto";

export const CALL_RING_TIMEOUT_MS = 45_000;
export const CALL_CONNECT_TIMEOUT_MS = 30_000;
export const CALL_RECONNECT_TIMEOUT_MS = 30_000;
export const CALL_TIME_WINDOW_MS = 60_000;
export const CALL_SEEN_LIMIT = 500;

export type CallSignalFrame = {
  type: "call_signal";
  kind: CallSignalKind;
  callId: string;
  to: string;
  counter: number;
  sentAt: number;
  ciphertext: string;
};
export type CallEndReason =
  | "completed"
  | "cancelled"
  | "rejected"
  | "rejected_elsewhere"
  | "taken_elsewhere"
  | "missed"
  | "no_answer"
  | "connect_timeout"
  | "peer_offline"
  | "connection_lost"
  | "offline"
  | "busy"
  | "not_allowed"
  | "rate_limited"
  | "clock"
  | "gone"
  | "failed";
export type CallState =
  | { phase: "idle" }
  | {
      phase: "outgoing" | "incoming" | "connecting" | "active";
      callId: string;
      peerId: string;
      kind?: "audio" | "video";
      reconnecting?: boolean;
    }
  | { phase: "ended"; callId: string; peerId: string; reason: CallEndReason };
export type CallError =
  | "already_in_call"
  | "wrong_state"
  | "not_connected"
  | "bad_peer_key"
  | "too_large";
export type CallResult = { ok: true } | { ok: false; error: CallError };
export type CallMachineDeps = {
  selfId: string;
  encryptionPrivateKey: Uint8Array;
  getPeerKey(peerId: string): Promise<Uint8Array>;
  sendFrame(frame: CallSignalFrame): boolean;
  sendControl?(frame: {
    type: "call_resume" | "call_leave";
    callId: string;
  }): boolean;
  ping?(): void;
  reconnectServer?(): void;
  onCallResumed?(): void;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  newCallId?: () => string;
  onSignal?(signal: {
    kind: CallSignalKind;
    callId: string;
    peerId: string;
    plaintext: Uint8Array;
  }): void;
  onChange?(state: CallState): void;
};
type RunningPhase = "outgoing" | "incoming" | "connecting" | "active";
type RunningCall = {
  callId: string;
  peerId: string;
  peerKey: Uint8Array;
  nextOut: number;
  lastIn?: number;
};
const ID_RE = /^[0-9a-f]{32}$/u;
const USER_RE = /^[0-9a-f]{64}$/u;
const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

export class CallMachine {
  private state: CallState = { phase: "idle" };
  private call: RunningCall | null = null;
  private ringTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly seen = new Set<string>();
  private starting = false;
  private generation = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private socketLost = false;
  private readonly resumePending = new Set<string>();
  private pcDisconnected = false;
  private readonly deferredCalls = new Map<string, RunningCall>();

  constructor(private readonly deps: CallMachineDeps) {}
  getState(): CallState {
    return this.state;
  }

  async start(
    peerId: string,
    plaintext = new Uint8Array(),
    kind: "audio" | "video" = "audio",
  ): Promise<CallResult> {
    if (
      this.starting ||
      (this.state.phase !== "idle" && this.state.phase !== "ended")
    )
      return { ok: false, error: "already_in_call" };
    if (!USER_RE.test(peerId) || peerId === this.deps.selfId)
      return { ok: false, error: "bad_peer_key" };
    this.starting = true;
    const generation = this.generation;
    try {
      let peerKey: Uint8Array;
      try {
        peerKey = await this.deps.getPeerKey(peerId);
      } catch {
        if (generation !== this.generation)
          return { ok: false, error: "not_connected" };
        return { ok: false, error: "bad_peer_key" };
      }
      if (generation !== this.generation)
        return { ok: false, error: "not_connected" };
      if (!(peerKey instanceof Uint8Array) || peerKey.length !== 32)
        return { ok: false, error: "bad_peer_key" };
      if (
        !(plaintext instanceof Uint8Array) ||
        plaintext.length > CALL_SIGNAL_MAX_PLAINTEXT_BYTES
      )
        return { ok: false, error: "too_large" };
      const callId = (this.deps.newCallId ?? newCallId)();
      const call: RunningCall = { callId, peerId, peerKey, nextOut: 0 };
      if (!this.send(call, peerKey, "invite", plaintext))
        return { ok: false, error: "not_connected" };
      this.remember(callId);
      this.call = call;
      this.change({ phase: "outgoing", callId, peerId, kind });
      this.armRing();
      return { ok: true };
    } finally {
      this.starting = false;
    }
  }

  accept(plaintext = new Uint8Array()): CallResult {
    if (this.state.phase !== "incoming" || !this.call)
      return { ok: false, error: "wrong_state" };
    if (
      !(plaintext instanceof Uint8Array) ||
      plaintext.length > CALL_SIGNAL_MAX_PLAINTEXT_BYTES
    )
      return { ok: false, error: "too_large" };
    if (!this.send(this.call, this.call.peerKey, "accept", plaintext))
      return { ok: false, error: "not_connected" };
    this.clearRing();
    this.change({
      phase: "connecting",
      callId: this.call.callId,
      peerId: this.call.peerId,
    });
    this.armConnect();
    return { ok: true };
  }

  hangUp(): boolean {
    const phase = this.state.phase;
    if (!this.isRunning(phase) || !this.call) return false;
    const kind =
      phase === "outgoing" ? "cancel" : phase === "incoming" ? "reject" : "end";
    const sent = this.send(
      this.call,
      this.call.peerKey,
      kind,
      new Uint8Array(),
    );
    if (!sent && phase !== "incoming") {
      this.deferredCalls.set(this.call.callId, this.call);
    }
    this.change({ phase: "idle" });
    return true;
  }
  sendIce(plaintext: Uint8Array): CallResult {
    if (
      (this.state.phase !== "connecting" && this.state.phase !== "active") ||
      !this.call
    )
      return { ok: false, error: "wrong_state" };
    if (
      !(plaintext instanceof Uint8Array) ||
      plaintext.length > CALL_SIGNAL_MAX_PLAINTEXT_BYTES
    )
      return { ok: false, error: "too_large" };
    if (!this.send(this.call, this.call.peerKey, "ice", plaintext))
      return {
        ok: false,
        error:
          plaintext.length > CALL_SIGNAL_MAX_PLAINTEXT_BYTES
            ? "too_large"
            : "not_connected",
      };
    return { ok: true };
  }
  markConnected(): boolean {
    if (this.state.phase !== "connecting" || !this.call) return false;
    this.clearConnect();
    this.change({
      phase: "active",
      callId: this.call.callId,
      peerId: this.call.peerId,
    });
    return true;
  }

  socketState(connected: boolean): void {
    if (!connected) this.generation++;
    if (!connected) {
      this.resumePending.clear();
      this.socketLost = true;
      if (this.state.phase === "incoming" && this.call) {
        this.end("connection_lost");
        return;
      }
      if (
        (this.state.phase === "outgoing" ||
          this.state.phase === "connecting") &&
        this.call
      ) {
        this.deferredCalls.set(this.call.callId, this.call);
        this.end("connection_lost");
        return;
      }
      if (this.state.phase === "active") this.pause();
      return;
    }
    for (const call of this.deferredCalls.values()) this.requestResume(call);
    if (this.state.phase === "active" && this.call && this.socketLost)
      this.requestResume(this.call);
    else this.socketLost = false;
  }

  private requestResume(call: RunningCall): void {
    if (this.resumePending.has(call.callId)) return;
    this.resumePending.add(call.callId);
    if (!this.deps.sendControl?.({ type: "call_resume", callId: call.callId }))
      this.resumePending.delete(call.callId);
  }

  peerConnectionState(state: RTCPeerConnectionState): void {
    if (this.state.phase !== "active" || !this.call) return;
    if (state === "disconnected" || state === "failed") {
      this.pcDisconnected = true;
      if (state === "disconnected") this.deps.ping?.();
      this.pause();
    } else if (state === "connected") {
      this.pcDisconnected = false;
      if (this.socketLost) this.deps.reconnectServer?.();
      this.refreshPause();
    }
  }

  leave(): void {
    if (
      this.call &&
      ["outgoing", "connecting", "active"].includes(this.state.phase)
    )
      this.deps.sendControl?.({ type: "call_leave", callId: this.call.callId });
  }

  pageHide(): void {
    if (
      !["outgoing", "connecting", "active"].includes(this.state.phase) ||
      !this.call
    )
      return;
    this.leave();
    this.clearReconnect();
    this.end("connection_lost");
  }

  private resumed(callId: string): void {
    if (!this.resumePending.delete(callId)) return;
    const deferred = this.deferredCalls.get(callId);
    if (deferred) {
      if (this.send(deferred, deferred.peerKey, "end", new Uint8Array()))
        this.deferredCalls.delete(callId);
      return;
    }
    if (this.call?.callId !== callId || this.state.phase !== "active") return;
    this.socketLost = false;
    this.refreshPause();
    this.deps.onCallResumed?.();
  }

  private hangUpWithReason(reason: CallEndReason): void {
    if (!this.isRunning(this.state.phase) || !this.call) return;
    const phase = this.state.phase;
    const kind =
      phase === "outgoing" ? "cancel" : phase === "incoming" ? "reject" : "end";
    if (
      !this.send(this.call, this.call.peerKey, kind, new Uint8Array()) &&
      phase !== "incoming"
    ) {
      this.deferredCalls.set(this.call.callId, this.call);
    }
    this.clearReconnect();
    this.end(reason);
  }

  private pause(): void {
    if (this.state.phase !== "active" || this.state.reconnecting) return;
    this.change({ ...this.state, reconnecting: true });
    this.reconnectTimer = this.setTimer(() => {
      this.reconnectTimer = null;
      if (this.state.phase === "active" && this.state.reconnecting)
        this.hangUpWithReason("connection_lost");
    }, CALL_RECONNECT_TIMEOUT_MS);
  }

  private refreshPause(): void {
    if (this.state.phase !== "active") return;
    if (
      !this.socketLost &&
      !this.resumePending.has(this.call?.callId ?? "") &&
      !this.pcDisconnected
    ) {
      this.clearReconnect();
      if (this.state.reconnecting)
        this.change({ ...this.state, reconnecting: false });
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) this.clearTimer(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  async handleFrame(frame: unknown): Promise<void> {
    try {
      if (!isObject(frame)) return;
      if (frame.type === "call_resumed" && typeof frame.callId === "string") {
        this.resumed(frame.callId);
        return;
      }
      if (frame.type === "call_peer_resumed") {
        if (
          typeof frame.callId === "string" &&
          frame.callId === this.call?.callId &&
          this.state.phase === "active"
        )
          this.deps.onCallResumed?.();
        return;
      }
      if (
        frame.type === "call_failed" &&
        frame.code === "unknown_call" &&
        typeof frame.callId === "string" &&
        this.resumePending.has(frame.callId)
      ) {
        this.resumePending.delete(frame.callId);
        if (this.deferredCalls.has(frame.callId)) {
          this.deferredCalls.delete(frame.callId);
          return;
        }
        if (this.call?.callId !== frame.callId) return;
        this.clearReconnect();
        this.socketLost = false;
        this.end("connection_lost");
        return;
      }
      if (frame.type === "call_signal") {
        await this.handleSignal(frame);
        return;
      }
      if (
        !(["call_failed", "call_taken", "call_ended"] as unknown[]).includes(
          frame.type,
        ) ||
        !ID_RE.test(String(frame.callId)) ||
        !this.call ||
        !this.isRunning(this.state.phase) ||
        frame.callId !== this.call.callId
      )
        return;
      const phase = this.state.phase as RunningPhase;
      if (frame.type === "call_taken") {
        if (phase === "incoming") this.end("taken_elsewhere");
        return;
      }
      if (frame.type === "call_ended") {
        if (typeof frame.reason !== "string") return;
        if (frame.reason === "rejected")
          this.end(phase === "incoming" ? "rejected_elsewhere" : "rejected");
        else if (frame.reason === "timeout")
          this.end(
            phase === "outgoing"
              ? "no_answer"
              : phase === "incoming"
                ? "missed"
                : "completed",
          );
        else if (frame.reason === "peer_offline") this.end("peer_offline");
        else this.end("failed");
        return;
      }
      if (typeof frame.code !== "string") return;
      const map: Record<string, CallEndReason> = {
        offline: "offline",
        busy: "busy",
        not_allowed: "not_allowed",
        rate_limited: "rate_limited",
        invalid_time: "clock",
        unknown_call: "gone",
        already_in_call: "failed",
        self_call: "failed",
        stale_counter: "failed",
        invalid_state: "failed",
      };
      if (
        ["invalid_time", "stale_counter", "invalid_state"].includes(frame.code)
      )
        this.send(
          this.call,
          this.call.peerKey,
          phase === "outgoing"
            ? "cancel"
            : phase === "incoming"
              ? "reject"
              : "end",
          new Uint8Array(),
        );
      this.end(map[frame.code] ?? "failed");
    } catch {
      /* Malformed or unauthentic call frames are ignored. */
    }
  }

  dismiss(): void {
    if (this.state.phase === "ended") this.change({ phase: "idle" });
  }
  dispose(): void {
    this.generation++;
    this.clearTimers();
    this.clearReconnect();
    this.call = null;
    this.resumePending.clear();
    this.deferredCalls.clear();
    this.change({ phase: "idle" });
  }

  private async handleSignal(f: Record<string, unknown>): Promise<void> {
    if (
      f.type !== "call_signal" ||
      typeof f.kind !== "string" ||
      !(CALL_SIGNAL_KINDS as readonly string[]).includes(f.kind) ||
      typeof f.callId !== "string" ||
      !ID_RE.test(f.callId) ||
      typeof f.from !== "string" ||
      !USER_RE.test(f.from) ||
      f.from === this.deps.selfId ||
      !Number.isSafeInteger(f.counter) ||
      (f.counter as number) < 0 ||
      !Number.isSafeInteger(f.sentAt) ||
      (f.sentAt as number) < 0 ||
      typeof f.ciphertext !== "string" ||
      f.ciphertext.length < 1 ||
      f.ciphertext.length > CALL_SIGNAL_MAX_LENGTH ||
      Math.abs(this.now() - (f.sentAt as number)) > CALL_TIME_WINDOW_MS
    )
      return;
    const kind = f.kind as CallSignalKind;
    if (kind === "invite") {
      if (
        (this.state.phase !== "idle" && this.state.phase !== "ended") ||
        this.starting ||
        this.seen.has(f.callId)
      )
        return;
      const generation = this.generation;
      let peerKey: Uint8Array;
      try {
        peerKey = await this.deps.getPeerKey(f.from);
      } catch {
        return;
      }
      if (
        generation !== this.generation ||
        (this.state.phase !== "idle" && this.state.phase !== "ended") ||
        this.starting ||
        this.seen.has(f.callId) ||
        !(peerKey instanceof Uint8Array) ||
        peerKey.length !== 32
      )
        return;
      let plaintext: Uint8Array;
      try {
        plaintext = decryptCallSignal({
          recipientEncryptionPrivateKey: this.deps.encryptionPrivateKey,
          senderEncryptionPublicKey: peerKey,
          senderId: f.from,
          recipientId: this.deps.selfId,
          kind,
          callId: f.callId,
          counter: f.counter as number,
          sentAt: f.sentAt as number,
          ciphertext: f.ciphertext,
        });
      } catch {
        return;
      }
      const call: RunningCall = {
        callId: f.callId,
        peerId: f.from,
        peerKey,
        nextOut: 0,
        lastIn: f.counter as number,
      };
      this.call = call;
      this.remember(f.callId);
      this.change({
        phase: "incoming",
        callId: call.callId,
        peerId: call.peerId,
      });
      this.armRing();
      this.deps.onSignal?.({
        kind,
        callId: call.callId,
        peerId: call.peerId,
        plaintext,
      });
      return;
    }
    const phase = this.state.phase;
    if (
      !this.call ||
      !this.isRunning(phase) ||
      f.callId !== this.call.callId ||
      f.from !== this.call.peerId
    )
      return;
    const allowed =
      phase === "outgoing"
        ? ["accept", "reject"]
        : phase === "incoming"
          ? ["cancel"]
          : ["ice", "end"];
    if (
      !allowed.includes(kind) ||
      (this.call.lastIn !== undefined &&
        (f.counter as number) <= this.call.lastIn)
    )
      return;
    let plaintext: Uint8Array;
    try {
      plaintext = decryptCallSignal({
        recipientEncryptionPrivateKey: this.deps.encryptionPrivateKey,
        senderEncryptionPublicKey: this.call.peerKey,
        senderId: f.from,
        recipientId: this.deps.selfId,
        kind,
        callId: f.callId,
        counter: f.counter as number,
        sentAt: f.sentAt as number,
        ciphertext: f.ciphertext,
      });
    } catch {
      return;
    }
    this.call.lastIn = f.counter as number;
    if (kind === "accept") {
      this.clearRing();
      this.change({
        phase: "connecting",
        callId: this.call.callId,
        peerId: this.call.peerId,
      });
      this.armConnect();
    } else if (kind === "reject") this.end("rejected");
    else if (kind === "cancel") this.end("cancelled");
    else if (kind === "end") this.end("completed");
    this.deps.onSignal?.({
      kind,
      callId: this.call?.callId ?? f.callId,
      peerId: f.from,
      plaintext,
    });
  }
  private send(
    call: RunningCall,
    peerKey: Uint8Array,
    kind: CallSignalKind,
    plaintext: Uint8Array,
  ): boolean {
    try {
      if (
        !(plaintext instanceof Uint8Array) ||
        plaintext.length > CALL_SIGNAL_MAX_PLAINTEXT_BYTES
      )
        return false;
      const counter = call.nextOut,
        sentAt = this.now();
      const ciphertext = encryptCallSignal({
        senderEncryptionPrivateKey: this.deps.encryptionPrivateKey,
        recipientEncryptionPublicKey: peerKey,
        senderId: this.deps.selfId,
        recipientId: call.peerId,
        kind,
        callId: call.callId,
        counter,
        sentAt,
        plaintext,
      });
      if (ciphertext.length > CALL_SIGNAL_MAX_LENGTH) return false;
      const frame: CallSignalFrame = {
        type: "call_signal",
        kind,
        callId: call.callId,
        to: call.peerId,
        counter,
        sentAt,
        ciphertext,
      };
      if (!this.deps.sendFrame(frame)) return false;
      call.nextOut++;
      return true;
    } catch {
      return false;
    }
  }
  private remember(id: string): void {
    this.seen.add(id);
    if (this.seen.size > CALL_SEEN_LIMIT)
      this.seen.delete(this.seen.values().next().value!);
  }
  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
  private setTimer(
    handler: () => void,
    ms: number,
  ): ReturnType<typeof setTimeout> {
    return (this.deps.setTimer ?? globalThis.setTimeout)(handler, ms);
  }
  private clearTimer(timer: ReturnType<typeof setTimeout>): void {
    (this.deps.clearTimer ?? globalThis.clearTimeout)(timer);
  }
  private isRunning(phase: CallState["phase"]): phase is RunningPhase {
    return (
      phase === "outgoing" ||
      phase === "incoming" ||
      phase === "connecting" ||
      phase === "active"
    );
  }
  private change(state: CallState): void {
    const same =
      this.state.phase === state.phase &&
      (state.phase === "idle" ||
        (this.state.phase !== "idle" &&
          this.state.callId === state.callId &&
          this.state.peerId === state.peerId &&
          (state.phase !== "active" ||
            this.state.phase !== "active" ||
            state.reconnecting === this.state.reconnecting) &&
          (state.phase !== "ended" ||
            (this.state.phase === "ended" &&
              this.state.reason === state.reason))));
    if (same) return;
    this.clearTimers();
    this.state = { ...state } as CallState;
    if (state.phase === "idle" || state.phase === "ended") {
      this.clearReconnect();
      this.socketLost = false;
      this.pcDisconnected = false;
      if (this.call && !this.deferredCalls.has(this.call.callId))
        this.resumePending.delete(this.call.callId);
      this.call = null;
    }
    this.deps.onChange?.(this.state);
  }
  private end(reason: CallEndReason): void {
    if (!this.call) return;
    this.change({
      phase: "ended",
      callId: this.call.callId,
      peerId: this.call.peerId,
      reason,
    });
  }
  private armRing(): void {
    this.clearTimers();
    this.ringTimer = this.setTimer(() => {
      this.ringTimer = null;
      if (this.state.phase === "outgoing" && this.call) {
        this.send(this.call, this.call.peerKey, "cancel", new Uint8Array());
        this.end("no_answer");
      } else if (this.state.phase === "incoming") this.end("missed");
    }, CALL_RING_TIMEOUT_MS);
  }
  private armConnect(): void {
    this.clearTimers();
    this.connectTimer = this.setTimer(() => {
      this.connectTimer = null;
      if (
        (this.state.phase === "connecting" || this.state.phase === "active") &&
        this.call
      ) {
        this.send(this.call, this.call.peerKey, "end", new Uint8Array());
        this.end("connect_timeout");
      }
    }, CALL_CONNECT_TIMEOUT_MS);
  }
  private clearRing(): void {
    if (this.ringTimer !== null) this.clearTimer(this.ringTimer);
    this.ringTimer = null;
  }
  private clearConnect(): void {
    if (this.connectTimer !== null) this.clearTimer(this.connectTimer);
    this.connectTimer = null;
  }
  private clearTimers(): void {
    this.clearRing();
    this.clearConnect();
  }
}
