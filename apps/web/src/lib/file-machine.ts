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
  | "failed";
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
  private readonly seen = new Set<string>();
  constructor(private readonly deps: FileMachineDeps) {}
  getState(): FileState {
    return this.state;
  }
  async offer(
    peerId: string,
    file: { name: string; size: number },
  ): Promise<boolean> {
    if (
      this.disposed ||
      (this.state.phase !== "idle" && this.state.phase !== "ended") ||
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
      (this.state.phase !== "offering" && this.state.phase !== "accepted") ||
      !this.transfer
    )
      return false;
    this.send(this.transfer, "cancel", { v: 1, type: "cancel" });
    this.clearTimer();
    this.transfer = null;
    this.change({ phase: "idle" });
    return true;
  }
  async handleFrame(frame: unknown): Promise<void> {
    if (!isObject(frame) || this.disposed) return;
    if (
      frame.type === "file_closed" &&
      this.transfer &&
      frame.transferId === this.transfer.transferId &&
      ["offering", "incoming", "accepted"].includes(this.state.phase)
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
      ["offering", "incoming", "accepted"].includes(this.state.phase)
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
      !["offer", "accept", "reject", "cancel"].includes(String(frame.kind)) ||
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
    const allowed =
      this.state.phase === "offering" ? ["accept", "reject"] : ["cancel"];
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
    } else if (value.type === "reject") this.end("rejected");
    else if (value.type === "cancel") this.end("cancelled");
  }
  socketState(connected: boolean): void {
    if (
      !connected &&
      this.transfer &&
      this.state.phase !== "idle" &&
      this.state.phase !== "ended"
    )
      this.end("disconnected");
  }
  dismiss(): void {
    if (this.state.phase === "ended") {
      this.transfer = null;
      this.change({ phase: "idle" });
    }
  }
  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.clearTimer();
    this.transfer = null;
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
    this.change({
      phase: "ended",
      transferId: this.transfer.transferId,
      peerId: this.transfer.peerId,
      name: this.transfer.name,
      size: this.transfer.size,
      reason,
    });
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
