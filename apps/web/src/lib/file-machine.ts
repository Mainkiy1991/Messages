import {
  CALL_SIGNAL_MAX_LENGTH,
  decryptFileSignal,
  encryptFileSignal,
  newCallId,
  type FileSignalKind,
} from "@messages/crypto";
import {
  decodeFileEnvelope,
  encodeFileEnvelope,
  FILE_MAX_BYTES,
} from "./file-envelope.js";
import { FileTransfer, type FileTransferSignal } from "./file-transfer.js";

export const FILE_TIME_WINDOW_MS = 60_000;
export const FILE_SEEN_LIMIT = 500;
export const FILE_TIMEOUT_MS = 65_000;
export type FileReason =
  | "rejected"
  | "cancelled"
  | "no_answer"
  | "answered_elsewhere"
  | "disconnected"
  | "offline"
  | "busy"
  | "not_allowed"
  | "rate_limited"
  | "failed"
  | "completed"
  | "no_connection";
export type FileState =
  | { phase: "idle" }
  | {
      phase: "offering" | "incoming" | "accepted";
      transferId: string;
      peerId: string;
      name: string;
      size: number;
    }
  | {
      phase: "ended";
      transferId: string;
      peerId: string;
      name: string;
      size: number;
      reason: FileReason;
    }
  | {
      phase: "transferring";
      transferId: string;
      peerId: string;
      name: string;
      size: number;
      bytes: number;
    };
export type FileSignalFrame = {
  type: "file_signal";
  kind: FileSignalKind;
  transferId: string;
  to: string;
  counter: number;
  sentAt: number;
  ciphertext: string;
};
type Running = {
  transferId: string;
  peerId: string;
  peerKey: Uint8Array;
  name: string;
  size: number;
  nextOut: number;
  lastIn?: number;
  source?: Blob;
};
export type FileMachineDeps = {
  selfId: string;
  encryptionPrivateKey: Uint8Array;
  getPeerKey(peerId: string): Promise<Uint8Array>;
  sendFrame(frame: FileSignalFrame): boolean;
  isCallActive(): boolean;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  newCallId?: () => string;
  onChange?(state: FileState): void;
  createPeerConnection?: () => RTCPeerConnection;
};
const idRe = /^[0-9a-f]{32}$/u,
  userRe = /^[0-9a-f]{64}$/u;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class FileMachine {
  private state: FileState = { phase: "idle" };
  private transfer: Running | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private generation = 0;
  private connection: FileTransfer | null = null;
  private readonly connections = new Set<FileTransfer>();
  private readonly pendingCloseTimers = new Map<
    ReturnType<typeof setTimeout>,
    FileTransfer
  >();
  private receivedFile: Blob | null = null;
  private readonly seen = new Set<string>();
  constructor(private readonly deps: FileMachineDeps) {}
  getState(): FileState {
    return this.state;
  }
  async offer(
    peerId: string,
    file: File | { name: string; size: number },
  ): Promise<boolean> {
    if (
      this.disposed ||
      (this.state.phase !== "idle" && this.state.phase !== "ended") ||
      this.receivedFile !== null ||
      this.deps.isCallActive() ||
      !userRe.test(peerId) ||
      peerId === this.deps.selfId ||
      !file ||
      typeof file.name !== "string" ||
      !Number.isSafeInteger(file.size) ||
      file.size < 1 ||
      file.size > FILE_MAX_BYTES
    )
      return false;
    const generation = this.generation;
    let key: Uint8Array;
    try {
      key = await this.deps.getPeerKey(peerId);
    } catch {
      return false;
    }
    if (
      this.disposed ||
      generation !== this.generation ||
      (this.state.phase !== "idle" && this.state.phase !== "ended") ||
      this.receivedFile !== null ||
      this.deps.isCallActive() ||
      !(key instanceof Uint8Array) ||
      key.length !== 32
    )
      return false;
    const transfer: Running = {
      transferId: (this.deps.newCallId ?? newCallId)(),
      peerId,
      peerKey: key,
      name: file.name,
      size: file.size,
      nextOut: 0,
      source: file instanceof Blob ? file : undefined,
    };
    if (
      !this.send(transfer, "offer", {
        v: 1,
        type: "offer",
        name: file.name,
        size: file.size,
      })
    )
      return false;
    this.remember(transfer.transferId);
    this.transfer = transfer;
    this.change({
      phase: "offering",
      transferId: transfer.transferId,
      peerId,
      name: file.name,
      size: file.size,
    });
    this.armTimer();
    return true;
  }
  accept(): boolean {
    if (
      this.state.phase !== "incoming" ||
      !this.transfer ||
      !this.send(this.transfer, "accept", { v: 1, type: "accept" })
    )
      return false;
    this.clearTimer();
    this.change({ ...this.state, phase: "accepted" });
    this.startTransfer("receiver");
    this.armTimer();
    return true;
  }
  reject(): boolean {
    if (this.state.phase !== "incoming" || !this.transfer) return false;
    this.send(this.transfer, "reject", { v: 1, type: "reject" });
    this.clearTimer();
    this.transfer = null;
    this.change({ phase: "idle" });
    return true;
  }
  cancel(): boolean {
    if (
      (this.state.phase !== "offering" &&
        this.state.phase !== "accepted" &&
        this.state.phase !== "transferring") ||
      !this.transfer
    )
      return false;
    const connection = this.connection;
    const sent = this.send(this.transfer, "cancel", { v: 1, type: "cancel" });
    this.clearTimer();
    connection?.stop();
    this.connection = null;
    this.transfer = null;
    this.change({ phase: "idle" });
    if (connection) {
      if (sent) {
        const timer = (this.deps.setTimer ?? setTimeout)(() => {
          this.pendingCloseTimers.delete(timer);
          connection.close();
        }, 2000);
        this.pendingCloseTimers.set(timer, connection);
      } else connection.close();
    }
    return true;
  }
  async handleFrame(frame: unknown): Promise<void> {
    if (!isObject(frame) || this.disposed) return;
    if (
      frame.type === "file_closed" &&
      this.transfer &&
      frame.transferId === this.transfer.transferId &&
      this.state.phase !== "transferring" &&
      ["offering", "incoming", "accepted", "transferring"].includes(
        this.state.phase,
      )
    ) {
      if (frame.reason === "timeout")
        this.end(this.state.phase === "accepted" ? "failed" : "no_answer");
      else if (
        frame.reason === "answered_elsewhere" ||
        frame.reason === "disconnected"
      )
        this.end(frame.reason);
      return;
    }
    if (
      frame.type === "file_failed" &&
      this.transfer &&
      frame.transferId === this.transfer.transferId &&
      this.state.phase !== "transferring" &&
      ["offering", "incoming", "accepted", "transferring"].includes(
        this.state.phase,
      )
    ) {
      const reason = frame.code === "not_found" ? "failed" : frame.code;
      if (
        ["not_allowed", "offline", "busy", "rate_limited", "failed"].includes(
          String(reason),
        )
      )
        this.end(reason as FileReason);
      return;
    }
    if (
      frame.type !== "file_signal" ||
      !["offer", "accept", "reject", "cancel", "signal", "done"].includes(
        String(frame.kind),
      ) ||
      typeof frame.transferId !== "string" ||
      !idRe.test(frame.transferId) ||
      typeof frame.from !== "string" ||
      !userRe.test(frame.from) ||
      frame.from === this.deps.selfId ||
      !Number.isSafeInteger(frame.counter) ||
      (frame.counter as number) < 0 ||
      !Number.isSafeInteger(frame.sentAt) ||
      Math.abs(this.now() - (frame.sentAt as number)) > FILE_TIME_WINDOW_MS ||
      typeof frame.ciphertext !== "string" ||
      !frame.ciphertext ||
      frame.ciphertext.length > CALL_SIGNAL_MAX_LENGTH
    )
      return;
    const kind = frame.kind as FileSignalKind;
    if (kind === "offer") {
      if (
        (this.state.phase !== "idle" && this.state.phase !== "ended") ||
        this.receivedFile !== null ||
        this.deps.isCallActive() ||
        this.seen.has(frame.transferId)
      )
        return;
      const generation = this.generation;
      let key: Uint8Array;
      try {
        key = await this.deps.getPeerKey(frame.from);
      } catch {
        return;
      }
      if (
        this.disposed ||
        generation !== this.generation ||
        (this.state.phase !== "idle" && this.state.phase !== "ended") ||
        this.receivedFile !== null ||
        this.deps.isCallActive() ||
        this.seen.has(frame.transferId) ||
        !(key instanceof Uint8Array) ||
        key.length !== 32
      )
        return;
      let value;
      try {
        value = decodeFileEnvelope(
          decryptFileSignal({
            recipientEncryptionPrivateKey: this.deps.encryptionPrivateKey,
            senderEncryptionPublicKey: key,
            senderId: frame.from,
            recipientId: this.deps.selfId,
            kind,
            transferId: frame.transferId,
            counter: frame.counter as number,
            sentAt: frame.sentAt as number,
            ciphertext: frame.ciphertext,
          }),
          kind,
        );
      } catch {
        return;
      }
      if (value.type !== "offer") return;
      this.remember(frame.transferId);
      this.transfer = {
        transferId: frame.transferId,
        peerId: frame.from,
        peerKey: key,
        name: value.name,
        size: value.size,
        nextOut: 0,
        lastIn: frame.counter as number,
      };
      this.change({
        phase: "incoming",
        transferId: frame.transferId,
        peerId: frame.from,
        name: value.name,
        size: value.size,
      });
      this.armTimer();
      return;
    }
    const current = this.transfer;
    if (
      !current ||
      this.state.phase === "idle" ||
      this.state.phase === "ended" ||
      frame.transferId !== current.transferId ||
      frame.from !== current.peerId
    )
      return;
    if (kind === "done") return;
    const allowed =
      this.state.phase === "offering"
        ? ["accept", "reject"]
        : this.state.phase === "incoming"
          ? ["cancel"]
          : ["accepted", "transferring"].includes(this.state.phase)
            ? ["cancel", "signal"]
            : [];
    if (
      !allowed.includes(kind) ||
      (current.lastIn !== undefined &&
        (frame.counter as number) <= current.lastIn)
    )
      return;
    let value;
    try {
      value = decodeFileEnvelope(
        decryptFileSignal({
          recipientEncryptionPrivateKey: this.deps.encryptionPrivateKey,
          senderEncryptionPublicKey: current.peerKey,
          senderId: frame.from,
          recipientId: this.deps.selfId,
          kind,
          transferId: current.transferId,
          counter: frame.counter as number,
          sentAt: frame.sentAt as number,
          ciphertext: frame.ciphertext,
        }),
        kind,
      );
    } catch {
      return;
    }
    current.lastIn = frame.counter as number;
    if (value.type === "accept") {
      this.clearTimer();
      this.change({ ...this.state, phase: "accepted" });
      this.armTimer();
      this.startTransfer("sender");
    } else if (value.type === "reject") this.end("rejected");
    else if (value.type === "cancel") this.end("cancelled");
    else if (value.type === "signal") {
      if (value.step === "failed")
        this.end(this.state.phase === "accepted" ? "no_connection" : "failed");
      else this.connection?.signal(value as FileTransferSignal);
    }
  }
  socketState(connected: boolean): void {
    if (
      !connected &&
      this.transfer &&
      this.state.phase !== "transferring" &&
      this.state.phase !== "idle" &&
      this.state.phase !== "ended"
    )
      this.end("disconnected");
  }
  dismiss(): void {
    if (this.state.phase === "ended") {
      this.closeConnection();
      this.transfer = null;
      this.receivedFile = null;
      this.change({ phase: "idle" });
    }
  }
  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.clearTimer();
    this.closeConnection();
    for (const [timer, connection] of this.pendingCloseTimers) {
      (this.deps.clearTimer ?? clearTimeout)(timer);
      connection.close();
    }
    this.pendingCloseTimers.clear();
    this.transfer = null;
    this.receivedFile = null;
    this.change({ phase: "idle" });
  }
  private send(
    transfer: Running,
    kind: FileSignalKind,
    envelope: Parameters<typeof encodeFileEnvelope>[0],
  ): boolean {
    try {
      const counter = transfer.nextOut,
        sentAt = this.now(),
        ciphertext = encryptFileSignal({
          senderEncryptionPrivateKey: this.deps.encryptionPrivateKey,
          recipientEncryptionPublicKey: transfer.peerKey,
          senderId: this.deps.selfId,
          recipientId: transfer.peerId,
          kind,
          transferId: transfer.transferId,
          counter,
          sentAt,
          plaintext: encodeFileEnvelope(envelope),
        });
      if (
        ciphertext.length > CALL_SIGNAL_MAX_LENGTH ||
        !this.deps.sendFrame({
          type: "file_signal",
          kind,
          transferId: transfer.transferId,
          to: transfer.peerId,
          counter,
          sentAt,
          ciphertext,
        })
      )
        return false;
      transfer.nextOut++;
      return true;
    } catch {
      return false;
    }
  }
  private end(reason: FileReason): void {
    if (!this.transfer) return;
    this.clearTimer();
    if (reason !== "completed") this.closeConnection();
    this.change({
      phase: "ended",
      transferId: this.transfer.transferId,
      peerId: this.transfer.peerId,
      name: this.transfer.name,
      size: this.transfer.size,
      reason,
    });
  }
  getReceivedFile(): Blob | null {
    return this.receivedFile;
  }
  private startTransfer(role: "sender" | "receiver"): void {
    if (!this.deps.createPeerConnection || !this.transfer || this.connection)
      return;
    const current = this.transfer;
    try {
      const holder: { connection?: FileTransfer } = {};
      const connection = new FileTransfer({
        role,
        size: current.size,
        source: current.source,
        createPeerConnection: this.deps.createPeerConnection,
        sendSignal: (signal) => this.send(current, "signal", signal),
        setTimer: this.deps.setTimer,
        clearTimer: this.deps.clearTimer,
        onOpen: () => {
          if (
            this.transfer !== current ||
            !["accepted", "transferring"].includes(this.state.phase)
          )
            return;
          this.clearTimer();
          this.change({
            phase: "transferring",
            transferId: current.transferId,
            peerId: current.peerId,
            name: current.name,
            size: current.size,
            bytes: 0,
          });
        },
        onProgress: (bytes) => {
          if (this.transfer !== current || this.state.phase !== "transferring")
            return;
          const before = Math.floor((this.state.bytes / current.size) * 100),
            after = Math.floor((bytes / current.size) * 100);
          if (before !== after || bytes === current.size)
            this.change({ ...this.state, bytes });
        },
        onComplete: (blob) => {
          if (
            this.transfer !== current ||
            !["accepted", "transferring"].includes(this.state.phase)
          )
            return;
          if (this.connection === connection) this.connection = null;
          if (blob) {
            this.receivedFile = blob;
            this.send(current, "done", { v: 1, type: "done" });
          }
          this.end("completed");
        },
        onFail: (reason) => {
          if (
            this.transfer !== current ||
            !["accepted", "transferring"].includes(this.state.phase)
          )
            return;
          this.send(current, "signal", {
            v: 1,
            type: "signal",
            step: "failed",
          });
          this.send(current, "cancel", { v: 1, type: "cancel" });
          this.end(reason);
        },
        onClose: () => {
          if (holder.connection) this.connections.delete(holder.connection);
        },
      });
      holder.connection = connection;
      this.connection = connection;
      this.connections.add(connection);
    } catch {
      this.send(current, "signal", { v: 1, type: "signal", step: "failed" });
      this.send(current, "cancel", { v: 1, type: "cancel" });
      this.end("no_connection");
    }
  }
  private closeConnection(): void {
    for (const connection of this.connections) connection.close();
    this.connection = null;
    this.connections.clear();
  }
  private remember(id: string): void {
    this.seen.add(id);
    if (this.seen.size > FILE_SEEN_LIMIT)
      this.seen.delete(this.seen.values().next().value!);
  }
  private armTimer(): void {
    this.clearTimer();
    this.timer = (this.deps.setTimer ?? setTimeout)(() => {
      this.timer = null;
      if (this.state.phase === "offering" || this.state.phase === "incoming")
        this.end("no_answer");
    }, FILE_TIMEOUT_MS);
  }
  private clearTimer(): void {
    if (this.timer !== null) (this.deps.clearTimer ?? clearTimeout)(this.timer);
    this.timer = null;
  }
  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
  private change(state: FileState): void {
    this.state = state;
    this.deps.onChange?.(state);
  }
}
