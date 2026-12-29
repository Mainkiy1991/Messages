import { CALL_MAX_LOCAL_CANDIDATES } from "./call-config.js";

export type FileTransferSignal =
  | { v: 1; type: "signal"; step: "description"; sdp: string }
  | {
      v: 1;
      type: "signal";
      step: "candidate";
      candidate: string;
      sdpMid: string | null;
      sdpMLineIndex: number | null;
    }
  | { v: 1; type: "signal"; step: "failed" };
export type FileTransferPeer = Pick<
  RTCPeerConnection,
  | "createDataChannel"
  | "createOffer"
  | "createAnswer"
  | "setLocalDescription"
  | "setRemoteDescription"
  | "addIceCandidate"
  | "close"
  | "connectionState"
  | "localDescription"
  | "onicecandidate"
  | "onconnectionstatechange"
  | "ondatachannel"
>;
export type FileTransferChannel = Pick<
  RTCDataChannel,
  | "label"
  | "readyState"
  | "bufferedAmount"
  | "bufferedAmountLowThreshold"
  | "binaryType"
  | "onopen"
  | "onmessage"
  | "onerror"
  | "onclose"
  | "onbufferedamountlow"
  | "send"
  | "close"
>;
export type FileTransferDeps = {
  role: "sender" | "receiver";
  size: number;
  source?: Blob;
  createPeerConnection(): FileTransferPeer;
  sendSignal(signal: FileTransferSignal): boolean;
  onOpen(): void;
  onProgress(bytes: number): void;
  onComplete(blob?: Blob): void;
  onFail(reason: "no_connection" | "failed"): void;
  onClose?(): void;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
};
const CHUNK = 16_384,
  HIGH = 1024 * 1024,
  LOW = 256 * 1024;

export class FileTransfer {
  private readonly pc: FileTransferPeer;
  private channel: FileTransferChannel | null = null;
  private closed = false;
  private opened = false;
  private finished = false;
  private localDescriptionReady = false;
  private remoteDescriptionReady = false;
  private localCandidates = 0;
  private pendingLocal: RTCIceCandidateInit[] = [];
  private pendingRemote: RTCIceCandidateInit[] = [];
  private chunks: ArrayBuffer[] = [];
  private received = 0;
  private lastActivity = Date.now();
  private connectionTimer: ReturnType<typeof setTimeout> | null = null;
  private inactivityTimer: ReturnType<typeof setTimeout> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private queue = Promise.resolve();
  private pumping = false;
  constructor(private readonly deps: FileTransferDeps) {
    this.pc = deps.createPeerConnection();
    this.pc.onicecandidate = (event) => {
      if (
        !event.candidate ||
        !event.candidate.candidate ||
        this.closed ||
        this.finished
      )
        return;
      const c = event.candidate.toJSON();
      const signal: FileTransferSignal = {
        v: 1,
        type: "signal",
        step: "candidate",
        candidate: c.candidate ?? "",
        sdpMid: c.sdpMid ?? null,
        sdpMLineIndex: c.sdpMLineIndex ?? null,
      };
      if (!this.localDescriptionReady) {
        if (this.pendingLocal.length < CALL_MAX_LOCAL_CANDIDATES)
          this.pendingLocal.push(c);
      } else this.emitCandidate(signal);
    };
    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === "failed")
        this.fail(this.opened ? "failed" : "no_connection");
    };
    this.pc.ondatachannel = (event) => {
      if (
        this.deps.role !== "receiver" ||
        this.channel ||
        event.channel.label !== "file"
      ) {
        if (event.channel.label !== "file" || this.channel)
          event.channel.close();
        return;
      }
      this.attach(event.channel);
    };
    if (deps.role === "sender") {
      const ch = this.pc.createDataChannel("file", { ordered: true });
      this.attach(ch);
      void this.negotiateOffer();
    }
    this.connectionTimer = this.timer(() => {
      this.connectionTimer = null;
      if (!this.opened) this.fail("no_connection");
    }, 30_000);
  }
  signal(value: FileTransferSignal): void {
    if (this.closed || this.finished) return;
    const run = this.queue.then(() => this.signalNow(value));
    this.queue = run.catch(() =>
      this.fail(this.opened ? "failed" : "no_connection"),
    );
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimers();
    if (this.channel)
      this.channel.onopen =
        this.channel.onmessage =
        this.channel.onerror =
        this.channel.onclose =
        this.channel.onbufferedamountlow =
          null;
    this.pc.onicecandidate =
      this.pc.onconnectionstatechange =
      this.pc.ondatachannel =
        null;
    try {
      this.channel?.close();
    } catch {
      /* ignored */
    }
    try {
      this.pc.close();
    } catch {
      /* ignored */
    }
    this.chunks = [];
    this.deps.onClose?.();
  }
  stop(): void {
    if (this.closed) return;
    this.finished = true;
    this.clearTimers();
  }
  private attach(channel: RTCDataChannel): void {
    if (this.closed) {
      channel.close();
      return;
    }
    this.channel = channel;
    channel.binaryType = "arraybuffer";
    channel.bufferedAmountLowThreshold = LOW;
    channel.onopen = () => {
      if (this.closed || this.finished || this.opened) return;
      this.opened = true;
      this.activity();
      this.clearConnectionTimer();
      this.deps.onOpen();
      if (this.deps.role === "sender") void this.pump();
    };
    channel.onmessage = (event) => {
      if (!this.closed) void this.message(event.data);
    };
    channel.onerror = () => this.fail(this.opened ? "failed" : "no_connection");
    channel.onclose = () => {
      if (this.deps.role === "receiver" && this.finished) this.close();
      else if (!this.finished)
        this.fail(this.opened ? "failed" : "no_connection");
    };
    channel.onbufferedamountlow = () => {
      if (this.opened && !this.finished) void this.pump();
    };
  }
  private async negotiateOffer(): Promise<void> {
    try {
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);
      if (this.closed || this.finished) return;
      this.localDescriptionReady = true;
      if (
        !this.deps.sendSignal({
          v: 1,
          type: "signal",
          step: "description",
          sdp: this.pc.localDescription?.sdp ?? offer.sdp ?? "",
        })
      )
        throw new Error("signal");
      this.flushLocal();
    } catch {
      this.fail("no_connection");
    }
  }
  private async signalNow(value: FileTransferSignal): Promise<void> {
    if (this.closed || this.finished) return;
    if (value.step === "failed") {
      this.fail(this.opened ? "failed" : "no_connection");
      return;
    }
    if (value.step === "candidate") {
      const c = {
        candidate: value.candidate,
        sdpMid: value.sdpMid,
        sdpMLineIndex: value.sdpMLineIndex,
      };
      if (!this.remoteDescriptionReady) {
        if (this.pendingRemote.length < 50) this.pendingRemote.push(c);
      } else await this.pc.addIceCandidate(c);
      return;
    }
    await this.pc.setRemoteDescription({
      type: this.deps.role === "receiver" ? "offer" : "answer",
      sdp: value.sdp,
    });
    if (this.closed || this.finished) return;
    this.remoteDescriptionReady = true;
    for (const c of this.pendingRemote.splice(0))
      await this.pc.addIceCandidate(c);
    if (this.deps.role === "receiver") {
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      if (this.closed || this.finished) return;
      this.localDescriptionReady = true;
      if (
        !this.deps.sendSignal({
          v: 1,
          type: "signal",
          step: "description",
          sdp: this.pc.localDescription?.sdp ?? answer.sdp ?? "",
        })
      )
        throw new Error("signal");
      this.flushLocal();
    }
  }
  private flushLocal(): void {
    for (const c of this.pendingLocal.splice(0))
      this.emitCandidate({
        v: 1,
        type: "signal",
        step: "candidate",
        candidate: c.candidate ?? "",
        sdpMid: c.sdpMid ?? null,
        sdpMLineIndex: c.sdpMLineIndex ?? null,
      });
  }
  private emitCandidate(signal: FileTransferSignal): void {
    if (
      signal.step !== "candidate" ||
      !signal.candidate ||
      this.closed ||
      this.finished ||
      this.localCandidates >= CALL_MAX_LOCAL_CANDIDATES
    )
      return;
    this.localCandidates++;
    if (!this.deps.sendSignal(signal) && !this.opened)
      this.fail(this.opened ? "failed" : "no_connection");
  }
  private async pump(): Promise<void> {
    const source = this.deps.source,
      ch = this.channel;
    if (
      this.closed ||
      this.finished ||
      !source ||
      !ch ||
      ch.readyState !== "open" ||
      this.pumping
    )
      return;
    this.pumping = true;
    try {
      let offset = this.sent;
      while (!this.closed && !this.finished && offset < this.deps.size) {
        if (ch.bufferedAmount > HIGH) return;
        const end = Math.min(offset + CHUNK, this.deps.size);
        const bytes = await source.slice(offset, end).arrayBuffer();
        if (this.closed || this.finished) return;
        ch.send(bytes);
        offset += bytes.byteLength;
        this.sent = offset;
        this.activity();
        this.deps.onProgress(offset);
      }
    } catch {
      this.fail("failed");
    } finally {
      this.pumping = false;
    }
  }
  private sent = 0;
  private async message(data: unknown): Promise<void> {
    if (this.closed || this.finished) return;
    if (this.deps.role === "sender") {
      if (data === "ok" && this.sent === this.deps.size) {
        this.finished = true;
        this.deps.onComplete();
        this.close();
      } else if (typeof data === "string" || data instanceof ArrayBuffer)
        this.fail("failed");
      return;
    }
    if (
      !(data instanceof ArrayBuffer) ||
      this.received + data.byteLength > this.deps.size
    ) {
      this.fail("failed");
      return;
    }
    this.chunks.push(data);
    this.received += data.byteLength;
    this.activity();
    this.deps.onProgress(this.received);
    if (this.received === this.deps.size) {
      this.finished = true;
      const blob = new Blob(this.chunks, { type: "application/octet-stream" });
      try {
        this.channel?.send("ok");
      } catch {
        this.fail("failed");
        return;
      }
      this.deps.onComplete(blob);
      this.closeTimer = this.timer(() => this.close(), 10_000);
    }
  }
  private fail(reason: "no_connection" | "failed"): void {
    if (this.closed || this.finished) return;
    this.finished = true;
    this.deps.onFail(reason);
    this.close();
  }
  private activity(): void {
    this.lastActivity = Date.now();
    if (!this.opened || this.closed || this.finished) return;
    if (this.inactivityTimer !== null) this.clear(this.inactivityTimer);
    this.inactivityTimer = this.timer(() => {
      this.inactivityTimer = null;
      if (Date.now() - this.lastActivity >= 30_000) this.fail("failed");
    }, 30_000);
  }
  private timer(fn: () => void, ms: number) {
    return (this.deps.setTimer ?? setTimeout)(fn, ms);
  }
  private clear(timer: ReturnType<typeof setTimeout>) {
    (this.deps.clearTimer ?? clearTimeout)(timer);
  }
  private clearConnectionTimer() {
    if (this.connectionTimer !== null) this.clear(this.connectionTimer);
    this.connectionTimer = null;
  }
  private clearTimers() {
    this.clearConnectionTimer();
    for (const t of [this.inactivityTimer, this.closeTimer])
      if (t !== null) this.clear(t);
    this.inactivityTimer = this.closeTimer = null;
  }
}
