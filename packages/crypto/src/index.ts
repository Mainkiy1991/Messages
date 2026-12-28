import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import {
  generateMnemonic as bip39GenerateMnemonic,
  mnemonicToSeedSync,
  validateMnemonic as validateBip39Mnemonic,
} from "@scure/bip39";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { wordlist } from "@scure/bip39/wordlists/english.js";

export type KeyPair = { publicKey: Uint8Array; privateKey: Uint8Array };

export type DerivedKeys = {
  identity: KeyPair;
  encryption: KeyPair;
  historyKey: Uint8Array;
};

const HKDF_SALT = new Uint8Array(32);
const encoder = new TextEncoder();
const PIN_OPSLIMIT = 3;
const PIN_MEMLIMIT = 64 * 1024 * 1024;
const PIN_KEY_LENGTH = 32;

async function derivePinKey(
  pin: string,
  salt: Uint8Array,
): Promise<Uint8Array> {
  const pinBytes = encoder.encode(pin.normalize("NFKC"));
  try {
    const { default: sodium } = await import("libsodium-wrappers-sumo");
    await sodium.ready;
    return sodium.crypto_pwhash(
      PIN_KEY_LENGTH,
      pinBytes,
      salt,
      PIN_OPSLIMIT,
      PIN_MEMLIMIT,
      sodium.crypto_pwhash_ALG_ARGON2ID13,
    );
  } catch {
    throw new Error("PIN_KDF_FAILED");
  } finally {
    pinBytes.fill(0);
  }
}

export function normalizeMnemonic(input: string): string {
  return input.trim().toLowerCase().replace(/\s+/gu, " ");
}

export function generateMnemonic(words: 12 | 24): string {
  if (words !== 12 && words !== 24) {
    throw new RangeError("Mnemonic length must be 12 or 24 words");
  }
  return bip39GenerateMnemonic(wordlist, words === 12 ? 128 : 256);
}

export function validateMnemonic(mnemonic: string): boolean {
  return validateBip39Mnemonic(normalizeMnemonic(mnemonic), wordlist);
}

export function deriveKeys(mnemonic: string): DerivedKeys {
  if (!validateMnemonic(mnemonic)) {
    throw new Error("Invalid BIP-39 mnemonic");
  }

  const normalized = normalizeMnemonic(mnemonic);
  const seed = mnemonicToSeedSync(normalized.normalize("NFKD"));
  const identityPrivateKey = derive(seed, "messages/v1/identity");
  const encryptionPrivateKey = derive(seed, "messages/v1/encryption");
  const historyKey = derive(seed, "messages/v1/history");

  return {
    identity: {
      privateKey: identityPrivateKey,
      publicKey: ed25519.getPublicKey(identityPrivateKey),
    },
    encryption: {
      privateKey: encryptionPrivateKey,
      publicKey: x25519.getPublicKey(encryptionPrivateKey),
    },
    historyKey,
  };
}

export function generateDeviceKeys(): {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
} {
  const privateKey = randomBytes(32);
  return { privateKey, publicKey: ed25519.getPublicKey(privateKey) };
}

export function userIdFromPublicKey(publicKey: Uint8Array): string {
  if (publicKey.length !== 32)
    throw new RangeError("Public key must be 32 bytes");
  return Array.from(publicKey, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function deviceIdFromPublicKey(publicKey: Uint8Array): string {
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32)
    throw new RangeError("Public key must be 32 bytes");
  return bytesToHex(publicKey);
}

export function shortId(userId: string): string {
  return userId.slice(-10);
}

function derive(seed: Uint8Array, info: string): Uint8Array {
  return hkdf(sha256, seed, HKDF_SALT, encoder.encode(info), 32);
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/iu.test(hex)) {
    throw new TypeError("Invalid hexadecimal string");
  }
  return Uint8Array.from(hex.match(/.{2}/gu) ?? [], (byte) =>
    Number.parseInt(byte, 16),
  );
}

export type WrappedSecrets = {
  v: 1;
  kdf: "argon2id";
  mem: 65536;
  iters: 3;
  salt: string;
  nonce: string;
  ciphertext: string;
};

export type WrappedServerSession = {
  v: 1;
  nonce: string;
  ciphertext: string;
};

const SERVER_SESSION_INFO = "messages/v1/pin-server-session";

export function wrapServerSession(
  sessionBytes: Uint8Array,
  identityPrivateKey: Uint8Array,
): WrappedServerSession {
  if (!(sessionBytes instanceof Uint8Array) || sessionBytes.length === 0)
    throw new TypeError("Server session data is required");
  if (
    !(identityPrivateKey instanceof Uint8Array) ||
    identityPrivateKey.length !== 32
  )
    throw new TypeError("Identity private key must be 32 bytes");
  const key = derive(identityPrivateKey, SERVER_SESSION_INFO);
  const nonce = randomBytes(24);
  try {
    const ciphertext = xchacha20poly1305(
      key,
      nonce,
      encoder.encode(`${SERVER_SESSION_INFO}/aad`),
    ).encrypt(sessionBytes);
    return {
      v: 1,
      nonce: bytesToBase64(nonce),
      ciphertext: bytesToBase64(ciphertext),
    };
  } finally {
    key.fill(0);
  }
}

export function unwrapServerSession(
  blob: unknown,
  identityPrivateKey: Uint8Array,
): Uint8Array {
  try {
    if (
      !(identityPrivateKey instanceof Uint8Array) ||
      identityPrivateKey.length !== 32
    )
      throw new Error();
    const value = blob as Partial<WrappedServerSession>;
    if (
      !value ||
      typeof value !== "object" ||
      value.v !== 1 ||
      typeof value.nonce !== "string" ||
      typeof value.ciphertext !== "string"
    )
      throw new Error();
    const nonce = base64ToBytes(value.nonce);
    const ciphertext = base64ToBytes(value.ciphertext);
    if (nonce.length !== 24 || ciphertext.length < 16) throw new Error();
    const key = derive(identityPrivateKey, SERVER_SESSION_INFO);
    try {
      return xchacha20poly1305(
        key,
        nonce,
        encoder.encode(`${SERVER_SESSION_INFO}/aad`),
      ).decrypt(ciphertext);
    } finally {
      key.fill(0);
    }
  } catch {
    throw new Error("SERVER_SESSION_INVALID");
  }
}

/** Encrypt opaque session-secret bytes using the production Argon2id parameters. */
export async function wrapSecrets(
  secretsBytes: Uint8Array,
  pin: string,
): Promise<WrappedSecrets> {
  if (!(secretsBytes instanceof Uint8Array) || secretsBytes.length === 0)
    throw new TypeError("Secret data is required");
  if (typeof pin !== "string" || Array.from(pin).length < 6)
    throw new TypeError("PIN_TOO_SHORT");
  const salt = randomBytes(16);
  const nonce = randomBytes(24);
  const key = await derivePinKey(pin, salt);
  try {
    const aad = encoder.encode("messages/v1/pin-secrets");
    const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(secretsBytes);
    return {
      v: 1,
      kdf: "argon2id",
      mem: 65536,
      iters: 3,
      salt: bytesToBase64(salt),
      nonce: bytesToBase64(nonce),
      ciphertext: bytesToBase64(ciphertext),
    };
  } finally {
    key.fill(0);
  }
}

/** Decrypt an authenticated PIN blob; all malformed blobs and wrong PINs share a safe error. */
export async function unwrapSecrets(
  blob: unknown,
  pin: string,
): Promise<Uint8Array> {
  try {
    if (typeof pin !== "string" || Array.from(pin).length < 6)
      throw new Error();
    const value = blob as Partial<WrappedSecrets>;
    if (
      !value ||
      typeof value !== "object" ||
      value.v !== 1 ||
      value.kdf !== "argon2id" ||
      value.mem !== 65536 ||
      value.iters !== 3
    )
      throw new Error();
    const salt = base64ToBytes(value.salt!);
    const nonce = base64ToBytes(value.nonce!);
    const ciphertext = base64ToBytes(value.ciphertext!);
    if (salt.length !== 16 || nonce.length !== 24 || ciphertext.length < 16)
      throw new Error();
    const key = await derivePinKey(pin, salt);
    try {
      return xchacha20poly1305(
        key,
        nonce,
        encoder.encode("messages/v1/pin-secrets"),
      ).decrypt(ciphertext);
    } finally {
      key.fill(0);
    }
  } catch (error) {
    if (error instanceof Error && error.message === "PIN_KDF_FAILED")
      throw error;
    throw new Error("PIN_INVALID");
  }
}

const MESSAGE_INFO = encoder.encode("messages/v1/message");
const HISTORY_INFO = encoder.encode("messages/v1/history-entry");
const CONTACTS_INFO = encoder.encode("messages/v1/contacts");
export const CONTACT_BOOK_MAX_BYTES = 200 * 1024;
const DEVICE_LABEL_INFO = "messages/v1/device-label";
const PROFILE_KEY_INFO = "messages/v1/profile-key";
const PROFILE_AAD_PREFIX = "messages/v1/profile";
const PROFILE_WRAP_INFO = "messages/v1/profile-wrap";
const CALL_SIGNAL_INFO = "messages/v1/call-signal";
const FILE_SIGNAL_INFO = "messages/v1/file-signal";
export const CALL_SIGNAL_MAX_PLAINTEXT_BYTES = 11264;
export const CALL_SIGNAL_MAX_LENGTH = 15100;
export const CALL_SIGNAL_KINDS = [
  "invite",
  "accept",
  "reject",
  "cancel",
  "end",
  "ice",
] as const;
export type CallSignalKind = (typeof CALL_SIGNAL_KINDS)[number];
export const FILE_SIGNAL_KINDS = [
  "offer",
  "accept",
  "reject",
  "cancel",
  "signal",
  "done",
] as const;
export type FileSignalKind = (typeof FILE_SIGNAL_KINDS)[number];
export const PROFILE_NAME_MAX_CHARS = 64;
export const PROFILE_ABOUT_MAX_CHARS = 200;
export const PROFILE_BLOB_MAX_LENGTH = 2048;
export const PROFILE_WRAP_MAX_LENGTH = 128;
const PROFILE_DISALLOWED_CHARACTERS =
  /[\p{Cc}\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/u;
const REPLY_PREVIEW_DISALLOWED_CHARACTERS =
  /[\p{Cc}\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/u;
const VERSION = 1;
const MESSAGE_VERSION_V2 = 2;
const NONCE_LENGTH = 24;
const MAX_DEVICE_LABEL_BLOB_LENGTH = 512;
const MAX_TEXT_CHARS = 4000;
const MAX_TEXT_BYTES = 16 * 1024;

export class DecryptError extends Error {
  constructor() {
    super("DECRYPT_FAILED");
    this.name = "DecryptError";
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return globalThis.btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  if (
    typeof value !== "string" ||
    value.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
      value,
    )
  )
    throw new TypeError("Invalid base64 string");
  try {
    const binary = globalThis.atob(value);
    const result = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    if (bytesToBase64(result) !== value)
      throw new TypeError("Invalid base64 string");
    return result;
  } catch {
    throw new TypeError("Invalid base64 string");
  }
}

export function newClientMsgId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function newReplayMessageId(): string {
  return bytesToBase64(randomBytes(16));
}

export const MAX_EDIT_REV = 100;

export type ReplyRef = {
  id: string;
  author: "self" | "other";
  preview: string;
};

export type CallRecord = {
  kind: "audio" | "video";
  outcome: "done" | "missed" | "declined" | "failed";
  durationSec?: number;
};

export function validateCallRecord(value: unknown): CallRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Invalid call record");
  const candidate = value as Record<string, unknown>;
  if (
    (candidate.kind !== "audio" && candidate.kind !== "video") ||
    !["done", "missed", "declined", "failed"].includes(
      candidate.outcome as string,
    )
  )
    throw new TypeError("Invalid call record");
  if (candidate.outcome === "done") {
    if (
      !Number.isInteger(candidate.durationSec) ||
      (candidate.durationSec as number) < 0 ||
      (candidate.durationSec as number) > 86400
    )
      throw new TypeError("Invalid call record");
    return {
      kind: candidate.kind,
      outcome: candidate.outcome,
      durationSec: candidate.durationSec as number,
    };
  }
  if (Object.hasOwn(candidate, "durationSec"))
    throw new TypeError("Invalid call record");
  return {
    kind: candidate.kind,
    outcome: candidate.outcome as CallRecord["outcome"],
  };
}

function readCallRecord(value: unknown): CallRecord | undefined {
  try {
    return validateCallRecord(value);
  } catch {
    return undefined;
  }
}

export function sanitizeReplyPreview(text: string): string {
  return text
    .replace(/\s+/gu, " ")
    .split(REPLY_PREVIEW_DISALLOWED_CHARACTERS)
    .join("")
    .trim();
}

export function validateReplyTo(value: unknown): ReplyRef {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Invalid reply reference");
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.id !== "string" ||
    (candidate.author !== "self" && candidate.author !== "other") ||
    typeof candidate.preview !== "string"
  )
    throw new TypeError("Invalid reply reference");
  checkMessageId(candidate.id);
  const preview = candidate.preview
    .replace(/[\r\n\u2028\u2029]+/gu, " ")
    .trim();
  const previewLength = Array.from(preview).length;
  if (
    previewLength < 1 ||
    previewLength > 120 ||
    REPLY_PREVIEW_DISALLOWED_CHARACTERS.test(preview)
  )
    throw new TypeError("Invalid reply reference");
  return { id: candidate.id, author: candidate.author, preview };
}

function readReplyTo(value: unknown): ReplyRef | undefined {
  try {
    return validateReplyTo(value);
  } catch {
    return undefined;
  }
}

export function validateForwarded(value: unknown): true {
  if (value !== true) throw new TypeError("Invalid forwarded flag");
  return true;
}

function readForwarded(value: unknown): true | undefined {
  return value === true ? true : undefined;
}

export type DecryptedMessage = {
  text?: string;
  sentAt?: number;
  v?: 2;
  id?: string;
  type?: string;
  rev?: number;
  replyTo?: ReplyRef;
  forwarded?: true;
  call?: CallRecord;
};

type MessageBodyBuilder = (
  id: string,
  sentAt: number,
) => Record<string, unknown>;

function encryptMessageEnvelope(input: {
  senderEncryptionPrivateKey: Uint8Array;
  recipientEncryptionPublicKey: Uint8Array;
  senderId: string;
  recipientId: string;
  sentAt?: number;
  messageId?: string;
  buildBody: MessageBodyBuilder;
}): string {
  const sentAt = input.sentAt ?? Date.now();
  checkSentAt(sentAt);
  const id = input.messageId ?? newReplayMessageId();
  checkMessageId(id);
  const idBytes = base64ToBytes(id);
  const senderEncryptionPublicKey = x25519.getPublicKey(
    input.senderEncryptionPrivateKey,
  );
  const shared = x25519.getSharedSecret(
    input.senderEncryptionPrivateKey,
    input.recipientEncryptionPublicKey,
  );
  if (shared.every((byte) => byte === 0))
    throw new TypeError("Invalid X25519 shared secret");
  const key = hkdf(
    sha256,
    shared,
    HKDF_SALT,
    concat(
      MESSAGE_INFO,
      senderEncryptionPublicKey,
      input.recipientEncryptionPublicKey,
    ),
    32,
  );
  const nonce = randomBytes(NONCE_LENGTH);
  const aad = encoder.encode(
    `messages/v2/message\n${input.senderId}\n${input.recipientId}\n${bytesToHex(senderEncryptionPublicKey)}\n${bytesToHex(input.recipientEncryptionPublicKey)}\n${id}`,
  );
  const plaintext = encoder.encode(JSON.stringify(input.buildBody(id, sentAt)));
  return bytesToBase64(
    concat(
      Uint8Array.of(MESSAGE_VERSION_V2),
      idBytes,
      nonce,
      xchacha20poly1305(key, nonce, aad).encrypt(plaintext),
    ),
  );
}

export function encryptTextMessage(input: {
  senderEncryptionPrivateKey: Uint8Array;
  recipientEncryptionPublicKey: Uint8Array;
  senderId: string;
  recipientId: string;
  text: string;
  sentAt?: number;
  messageId?: string;
  rev?: number;
  replyTo?: ReplyRef;
  forwarded?: boolean;
  call?: CallRecord;
}): string {
  checkKey(input.senderEncryptionPrivateKey);
  checkKey(input.recipientEncryptionPublicKey);
  checkIds(input.senderId, input.recipientId);
  if (input.rev !== undefined) checkEditRev(input.rev);
  checkText(input.text);
  const forwarded =
    input.forwarded === undefined
      ? undefined
      : validateForwarded(input.forwarded);
  if (forwarded === true && input.replyTo !== undefined)
    throw new TypeError("Forwarded message cannot have a reply reference");
  const replyTo =
    input.replyTo === undefined ? undefined : validateReplyTo(input.replyTo);
  const call =
    input.call === undefined ? undefined : validateCallRecord(input.call);
  if (
    call &&
    (input.replyTo !== undefined ||
      forwarded === true ||
      input.rev !== undefined)
  )
    throw new TypeError("Call record cannot have message metadata");
  return encryptMessageEnvelope({
    ...input,
    buildBody: (id, sentAt) => ({
      v: 2,
      id,
      type: "text",
      text: input.text,
      sentAt,
      ...(input.rev === undefined ? {} : { rev: input.rev }),
      ...(forwarded === true ? { forwarded: true } : {}),
      ...(replyTo === undefined ? {} : { replyTo }),
      ...(call === undefined ? {} : { call }),
    }),
  });
}

export function decryptTextMessage(input: {
  recipientEncryptionPrivateKey: Uint8Array;
  senderEncryptionPublicKey: Uint8Array;
  senderId: string;
  recipientId: string;
  ciphertext: string;
}): DecryptedMessage {
  try {
    checkKey(input.recipientEncryptionPrivateKey);
    checkKey(input.senderEncryptionPublicKey);
    checkIds(input.senderId, input.recipientId);
    const packed = base64ToBytes(input.ciphertext);
    const isV2 = packed[0] === MESSAGE_VERSION_V2;
    const idBytes = isV2 ? packed.subarray(1, 17) : undefined;
    if (
      isV2 &&
      (idBytes!.length !== 16 || packed.length < 1 + 16 + NONCE_LENGTH + 16)
    )
      throw new Error();
    const decoded = isV2
      ? {
          nonce: packed.subarray(17, 17 + NONCE_LENGTH),
          body: packed.subarray(17 + NONCE_LENGTH),
        }
      : decodeEnvelope(packed);
    const recipientEncryptionPublicKey = x25519.getPublicKey(
      input.recipientEncryptionPrivateKey,
    );
    const shared = x25519.getSharedSecret(
      input.recipientEncryptionPrivateKey,
      input.senderEncryptionPublicKey,
    );
    if (shared.every((byte) => byte === 0))
      throw new Error("small order point");
    const key = hkdf(
      sha256,
      shared,
      HKDF_SALT,
      concat(
        MESSAGE_INFO,
        input.senderEncryptionPublicKey,
        recipientEncryptionPublicKey,
      ),
      32,
    );
    if (isV2) {
      const id = bytesToBase64(idBytes!);
      const aad = encoder.encode(
        `messages/v2/message\n${input.senderId}\n${input.recipientId}\n${bytesToHex(input.senderEncryptionPublicKey)}\n${bytesToHex(recipientEncryptionPublicKey)}\n${id}`,
      );
      const value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          xchacha20poly1305(key, decoded.nonce, aad).decrypt(decoded.body),
        ),
      ) as Record<string, unknown>;
      if (value.v !== 2 || value.id !== id || typeof value.type !== "string")
        throw new Error();
      if (typeof value.sentAt !== "number") throw new Error();
      checkSentAt(value.sentAt);
      if (value.type !== "text")
        return { v: 2, id, type: value.type, sentAt: value.sentAt };
      if (typeof value.text !== "string") throw new Error();
      checkText(value.text);
      const forwarded = readForwarded(value.forwarded);
      const replyTo = forwarded ? undefined : readReplyTo(value.replyTo);
      const call =
        !Object.hasOwn(value, "forwarded") &&
        !Object.hasOwn(value, "replyTo") &&
        !Object.hasOwn(value, "rev")
          ? readCallRecord(value.call)
          : undefined;
      if (value.rev !== undefined) {
        const rev = value.rev as number;
        checkEditRev(rev);
        return {
          v: 2,
          id,
          type: "text",
          text: value.text,
          sentAt: value.sentAt,
          rev,
          ...(forwarded === true ? { forwarded: true } : {}),
          ...(replyTo === undefined ? {} : { replyTo }),
          ...(call === undefined ? {} : { call }),
        };
      }
      return {
        v: 2,
        id,
        type: "text",
        text: value.text,
        sentAt: value.sentAt,
        ...(forwarded === true ? { forwarded: true } : {}),
        ...(replyTo === undefined ? {} : { replyTo }),
        ...(call === undefined ? {} : { call }),
      };
    }
    const aad = encoder.encode(
      `messages/v1/message\n${input.senderId}\n${input.recipientId}`,
    );
    return decodePayload(
      xchacha20poly1305(key, decoded.nonce, aad).decrypt(decoded.body),
    );
  } catch {
    throw new DecryptError();
  }
}

function encryptHistoryEnvelope(input: {
  historyKey: Uint8Array;
  clientMsgId: string;
  peerId: string;
  sentAt: number;
  senderId: string;
  messageId?: string;
  buildBody: MessageBodyBuilder;
}): string {
  const key = hkdf(sha256, input.historyKey, HKDF_SALT, HISTORY_INFO, 32);
  const nonce = randomBytes(NONCE_LENGTH);
  const id = input.messageId ?? newReplayMessageId();
  checkMessageId(id);
  const idBytes = base64ToBytes(id);
  const aad = encoder.encode(
    `messages/v2/history-entry\n${input.senderId}\n${input.peerId}\n${id}\n${input.clientMsgId}`,
  );
  const plaintext = encoder.encode(
    JSON.stringify(input.buildBody(id, input.sentAt)),
  );
  return bytesToBase64(
    concat(
      Uint8Array.of(MESSAGE_VERSION_V2),
      idBytes,
      nonce,
      xchacha20poly1305(key, nonce, aad).encrypt(plaintext),
    ),
  );
}

export function encryptHistoryEntry(input: {
  historyKey: Uint8Array;
  clientMsgId: string;
  peerId: string;
  text: string;
  sentAt: number;
  senderId: string;
  messageId?: string;
  rev?: number;
  replyTo?: ReplyRef;
  forwarded?: boolean;
  call?: CallRecord;
}): string {
  checkKey(input.historyKey);
  checkId(input.clientMsgId, 32, /^[0-9a-f]{32}$/u);
  checkId(input.peerId, 64, /^[0-9a-f]{64}$/u);
  checkIds(input.senderId, input.peerId);
  if (input.rev !== undefined) checkEditRev(input.rev);
  checkText(input.text);
  checkSentAt(input.sentAt);
  const forwarded =
    input.forwarded === undefined
      ? undefined
      : validateForwarded(input.forwarded);
  if (forwarded === true && input.replyTo !== undefined)
    throw new TypeError("Forwarded message cannot have a reply reference");
  const replyTo =
    input.replyTo === undefined ? undefined : validateReplyTo(input.replyTo);
  const call =
    input.call === undefined ? undefined : validateCallRecord(input.call);
  if (
    call &&
    (input.replyTo !== undefined ||
      forwarded === true ||
      input.rev !== undefined)
  )
    throw new TypeError("Call record cannot have message metadata");
  return encryptHistoryEnvelope({
    ...input,
    buildBody: (id, sentAt) => ({
      v: 2,
      id,
      type: "text",
      text: input.text,
      sentAt,
      ...(input.rev === undefined ? {} : { rev: input.rev }),
      ...(forwarded === true ? { forwarded: true } : {}),
      ...(replyTo === undefined ? {} : { replyTo }),
      ...(call === undefined ? {} : { call }),
    }),
  });
}

export function decryptHistoryEntry(input: {
  historyKey: Uint8Array;
  clientMsgId: string;
  peerId: string;
  entry: string;
  senderId: string;
}): DecryptedMessage {
  try {
    checkKey(input.historyKey);
    checkId(input.clientMsgId, 32, /^[0-9a-f]{32}$/u);
    checkId(input.peerId, 64, /^[0-9a-f]{64}$/u);
    checkIds(input.senderId, input.peerId);
    const packed = base64ToBytes(input.entry);
    const isV2 = packed[0] === MESSAGE_VERSION_V2;
    const idBytes = isV2 ? packed.subarray(1, 17) : undefined;
    if (
      isV2 &&
      (idBytes!.length !== 16 || packed.length < 1 + 16 + NONCE_LENGTH + 16)
    )
      throw new Error();
    const decoded = isV2
      ? {
          nonce: packed.subarray(17, 17 + NONCE_LENGTH),
          body: packed.subarray(17 + NONCE_LENGTH),
        }
      : decodeEnvelope(packed);
    const key = hkdf(sha256, input.historyKey, HKDF_SALT, HISTORY_INFO, 32);
    if (isV2) {
      const id = bytesToBase64(idBytes!);
      const aad = encoder.encode(
        `messages/v2/history-entry\n${input.senderId}\n${input.peerId}\n${id}\n${input.clientMsgId}`,
      );
      const value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          xchacha20poly1305(key, decoded.nonce, aad).decrypt(decoded.body),
        ),
      ) as Record<string, unknown>;
      if (value.v !== 2 || value.id !== id || typeof value.type !== "string")
        throw new Error();
      if (typeof value.sentAt !== "number") throw new Error();
      checkSentAt(value.sentAt);
      if (value.type !== "text")
        return { v: 2, id, type: value.type, sentAt: value.sentAt };
      if (typeof value.text !== "string") throw new Error();
      checkText(value.text);
      const forwarded = readForwarded(value.forwarded);
      const replyTo = forwarded ? undefined : readReplyTo(value.replyTo);
      const call =
        !Object.hasOwn(value, "forwarded") &&
        !Object.hasOwn(value, "replyTo") &&
        !Object.hasOwn(value, "rev")
          ? readCallRecord(value.call)
          : undefined;
      if (value.rev !== undefined) {
        const rev = value.rev as number;
        checkEditRev(rev);
        return {
          v: 2,
          id,
          type: "text",
          text: value.text,
          sentAt: value.sentAt,
          rev,
          ...(forwarded === true ? { forwarded: true } : {}),
          ...(replyTo === undefined ? {} : { replyTo }),
          ...(call === undefined ? {} : { call }),
        };
      }
      return {
        v: 2,
        id,
        type: "text",
        text: value.text,
        sentAt: value.sentAt,
        ...(forwarded === true ? { forwarded: true } : {}),
        ...(replyTo === undefined ? {} : { replyTo }),
        ...(call === undefined ? {} : { call }),
      } as {
        v: 2;
        id: string;
        type: string;
        text: string;
        sentAt: number;
      };
    }
    const aad = encoder.encode(
      `messages/v1/history-entry\n${input.clientMsgId}\n${input.peerId}`,
    );
    return decodePayload(
      xchacha20poly1305(key, decoded.nonce, aad).decrypt(decoded.body),
    );
  } catch {
    throw new DecryptError();
  }
}

export function encryptContactBook(input: {
  historyKey: Uint8Array;
  contacts: Record<string, string>;
  notes?: Record<string, string>;
}): string {
  checkKey(input.historyKey);
  validateContacts(input.contacts);
  const notes = input.notes === undefined ? {} : input.notes;
  validateNotes(input.contacts, notes);
  const book = {
    v: VERSION,
    contacts: input.contacts,
    ...(Object.keys(notes).length ? { notes } : {}),
  };
  const plaintext = encoder.encode(JSON.stringify(book));
  if (plaintext.length > CONTACT_BOOK_MAX_BYTES)
    throw new RangeError("Contact book too large");
  const key = hkdf(sha256, input.historyKey, HKDF_SALT, CONTACTS_INFO, 32);
  const nonce = randomBytes(NONCE_LENGTH);
  return bytesToBase64(
    concat(
      Uint8Array.of(VERSION),
      nonce,
      xchacha20poly1305(key, nonce, CONTACTS_INFO).encrypt(plaintext),
    ),
  );
}

export function decryptContactBook(input: {
  historyKey: Uint8Array;
  blob: string;
}): Record<string, string> {
  return decryptContactBookFull(input).contacts;
}

export function decryptContactBookFull(input: {
  historyKey: Uint8Array;
  blob: string;
}): { contacts: Record<string, string>; notes: Record<string, string> } {
  try {
    checkKey(input.historyKey);
    const packed = base64ToBytes(input.blob);
    const decoded = decodeEnvelope(packed);
    const key = hkdf(sha256, input.historyKey, HKDF_SALT, CONTACTS_INFO, 32);
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        xchacha20poly1305(key, decoded.nonce, CONTACTS_INFO).decrypt(
          decoded.body,
        ),
      ),
    ) as Record<string, unknown>;
    if (
      value.v !== VERSION ||
      !value.contacts ||
      typeof value.contacts !== "object" ||
      Array.isArray(value.contacts)
    )
      throw new Error("Invalid contact book");
    const contacts = value.contacts as Record<string, string>;
    validateContacts(contacts);
    const notesValue = value.notes === undefined ? {} : value.notes;
    if (
      !notesValue ||
      typeof notesValue !== "object" ||
      Array.isArray(notesValue)
    )
      throw new Error("Invalid contact notes");
    const notes: Record<string, string> = {};
    for (const [userId, note] of Object.entries(notesValue)) {
      if (!Object.hasOwn(contacts, userId)) continue;
      validateNote(note);
      notes[userId] = note;
    }
    return { contacts, notes };
  } catch {
    throw new DecryptError();
  }
}

export function deriveProfileKey(historyKey: Uint8Array): Uint8Array {
  checkKey(historyKey);
  return hkdf(
    sha256,
    historyKey,
    HKDF_SALT,
    encoder.encode(PROFILE_KEY_INFO),
    32,
  );
}

function validateProfileField(
  value: unknown,
  maxChars: number,
  required: boolean,
): asserts value is string {
  if (
    typeof value !== "string" ||
    (required && value.trim().length === 0) ||
    Array.from(value.trim()).length > maxChars ||
    PROFILE_DISALLOWED_CHARACTERS.test(value)
  )
    throw new TypeError("Invalid profile field");
}

export function encryptProfile(input: {
  profileKey: Uint8Array;
  ownerId: string;
  name: string;
  about?: string;
}): string {
  checkKey(input.profileKey);
  checkId(input.ownerId, 64, /^[0-9a-f]{64}$/u);
  const rawAbout = input.about ?? "";
  validateProfileField(input.name, PROFILE_NAME_MAX_CHARS, true);
  validateProfileField(rawAbout, PROFILE_ABOUT_MAX_CHARS, false);
  const name = input.name.trim();
  const about = rawAbout.trim();
  const nonce = randomBytes(NONCE_LENGTH);
  const aad = encoder.encode(`${PROFILE_AAD_PREFIX}\n${input.ownerId}`);
  const plaintext = encoder.encode(JSON.stringify({ v: VERSION, name, about }));
  const blob = bytesToBase64(
    concat(
      Uint8Array.of(VERSION),
      nonce,
      xchacha20poly1305(input.profileKey, nonce, aad).encrypt(plaintext),
    ),
  );
  if (blob.length > PROFILE_BLOB_MAX_LENGTH)
    throw new TypeError("Profile is too large");
  return blob;
}

export function decryptProfile(input: {
  profileKey: Uint8Array;
  ownerId: string;
  blob: string;
}): { name: string; about: string } {
  try {
    checkKey(input.profileKey);
    checkId(input.ownerId, 64, /^[0-9a-f]{64}$/u);
    if (
      typeof input.blob !== "string" ||
      input.blob.length > PROFILE_BLOB_MAX_LENGTH
    )
      throw new Error();
    const decoded = decodeEnvelope(base64ToBytes(input.blob));
    const aad = encoder.encode(`${PROFILE_AAD_PREFIX}\n${input.ownerId}`);
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        xchacha20poly1305(input.profileKey, decoded.nonce, aad).decrypt(
          decoded.body,
        ),
      ),
    ) as Record<string, unknown>;
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length !== 3 ||
      value.v !== VERSION ||
      typeof value.name !== "string" ||
      typeof value.about !== "string"
    )
      throw new Error();
    validateProfileField(value.name, PROFILE_NAME_MAX_CHARS, true);
    validateProfileField(value.about, PROFILE_ABOUT_MAX_CHARS, false);
    return { name: value.name.trim(), about: value.about.trim() };
  } catch {
    throw new DecryptError();
  }
}

export function wrapProfileKey(input: {
  ownerEncryptionPrivateKey: Uint8Array;
  recipientEncryptionPublicKey: Uint8Array;
  ownerId: string;
  recipientId: string;
  profileKey: Uint8Array;
}): string {
  checkKey(input.ownerEncryptionPrivateKey);
  checkKey(input.recipientEncryptionPublicKey);
  checkKey(input.profileKey);
  checkIds(input.ownerId, input.recipientId);
  const ownerPublic = x25519.getPublicKey(input.ownerEncryptionPrivateKey);
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(
      input.ownerEncryptionPrivateKey,
      input.recipientEncryptionPublicKey,
    );
  } catch {
    throw new TypeError("Invalid X25519 shared secret");
  }
  if (shared.every((byte) => byte === 0))
    throw new TypeError("Invalid X25519 shared secret");
  const key = hkdf(
    sha256,
    shared,
    HKDF_SALT,
    concat(
      encoder.encode(PROFILE_WRAP_INFO),
      ownerPublic,
      input.recipientEncryptionPublicKey,
    ),
    32,
  );
  const nonce = randomBytes(NONCE_LENGTH);
  const aad = encoder.encode(
    `${PROFILE_WRAP_INFO}\n${input.ownerId}\n${input.recipientId}\n${bytesToHex(ownerPublic)}\n${bytesToHex(input.recipientEncryptionPublicKey)}`,
  );
  const result = bytesToBase64(
    concat(
      Uint8Array.of(VERSION),
      nonce,
      xchacha20poly1305(key, nonce, aad).encrypt(input.profileKey),
    ),
  );
  if (result.length > PROFILE_WRAP_MAX_LENGTH)
    throw new TypeError("Profile wrap is too large");
  return result;
}

export function unwrapProfileKey(input: {
  recipientEncryptionPrivateKey: Uint8Array;
  ownerEncryptionPublicKey: Uint8Array;
  ownerId: string;
  recipientId: string;
  wrap: string;
}): Uint8Array {
  try {
    checkKey(input.recipientEncryptionPrivateKey);
    checkKey(input.ownerEncryptionPublicKey);
    checkIds(input.ownerId, input.recipientId);
    if (
      typeof input.wrap !== "string" ||
      input.wrap.length > PROFILE_WRAP_MAX_LENGTH
    )
      throw new Error();
    const decoded = decodeEnvelope(base64ToBytes(input.wrap));
    const recipientPublic = x25519.getPublicKey(
      input.recipientEncryptionPrivateKey,
    );
    const shared = x25519.getSharedSecret(
      input.recipientEncryptionPrivateKey,
      input.ownerEncryptionPublicKey,
    );
    if (shared.every((byte) => byte === 0)) throw new Error();
    const key = hkdf(
      sha256,
      shared,
      HKDF_SALT,
      concat(
        encoder.encode(PROFILE_WRAP_INFO),
        input.ownerEncryptionPublicKey,
        recipientPublic,
      ),
      32,
    );
    const aad = encoder.encode(
      `${PROFILE_WRAP_INFO}\n${input.ownerId}\n${input.recipientId}\n${bytesToHex(input.ownerEncryptionPublicKey)}\n${bytesToHex(recipientPublic)}`,
    );
    const profileKey = xchacha20poly1305(key, decoded.nonce, aad).decrypt(
      decoded.body,
    );
    if (profileKey.length !== 32) throw new Error();
    return profileKey;
  } catch {
    throw new DecryptError();
  }
}

export function newCallId(): string {
  return bytesToHex(randomBytes(16));
}

export function encryptCallSignal(input: {
  senderEncryptionPrivateKey: Uint8Array;
  recipientEncryptionPublicKey: Uint8Array;
  senderId: string;
  recipientId: string;
  kind: CallSignalKind;
  callId: string;
  counter: number;
  sentAt: number;
  plaintext: Uint8Array;
}): string {
  checkKey(input.senderEncryptionPrivateKey);
  checkKey(input.recipientEncryptionPublicKey);
  checkIds(input.senderId, input.recipientId);
  if (!(CALL_SIGNAL_KINDS as readonly string[]).includes(input.kind))
    throw new TypeError("Invalid call signal kind");
  checkId(input.callId, 32, /^[0-9a-f]{32}$/u);
  if (!Number.isSafeInteger(input.counter) || input.counter < 0)
    throw new TypeError("Invalid call signal counter");
  if (!Number.isSafeInteger(input.sentAt) || input.sentAt < 0)
    throw new TypeError("Invalid call signal timestamp");
  if (
    !(input.plaintext instanceof Uint8Array) ||
    input.plaintext.length > CALL_SIGNAL_MAX_PLAINTEXT_BYTES
  )
    throw new TypeError("Invalid call signal plaintext");
  const senderPublic = x25519.getPublicKey(input.senderEncryptionPrivateKey);
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(
      input.senderEncryptionPrivateKey,
      input.recipientEncryptionPublicKey,
    );
  } catch {
    throw new TypeError("Invalid X25519 shared secret");
  }
  if (shared.every((byte) => byte === 0))
    throw new TypeError("Invalid X25519 shared secret");
  const key = hkdf(
    sha256,
    shared,
    HKDF_SALT,
    concat(
      encoder.encode(CALL_SIGNAL_INFO),
      senderPublic,
      input.recipientEncryptionPublicKey,
    ),
    32,
  );
  const nonce = randomBytes(NONCE_LENGTH);
  const aad = encoder.encode(
    `${CALL_SIGNAL_INFO}\n${input.kind}\n${input.callId}\n${input.senderId}\n${input.recipientId}\n${bytesToHex(senderPublic)}\n${bytesToHex(input.recipientEncryptionPublicKey)}\n${input.sentAt}\n${input.counter}`,
  );
  const result = bytesToBase64(
    concat(
      Uint8Array.of(VERSION),
      nonce,
      xchacha20poly1305(key, nonce, aad).encrypt(input.plaintext),
    ),
  );
  if (result.length > CALL_SIGNAL_MAX_LENGTH)
    throw new TypeError("Call signal is too large");
  return result;
}

export function decryptCallSignal(input: {
  recipientEncryptionPrivateKey: Uint8Array;
  senderEncryptionPublicKey: Uint8Array;
  senderId: string;
  recipientId: string;
  kind: CallSignalKind;
  callId: string;
  counter: number;
  sentAt: number;
  ciphertext: string;
}): Uint8Array {
  try {
    checkKey(input.recipientEncryptionPrivateKey);
    checkKey(input.senderEncryptionPublicKey);
    checkIds(input.senderId, input.recipientId);
    if (!(CALL_SIGNAL_KINDS as readonly string[]).includes(input.kind))
      throw new Error();
    checkId(input.callId, 32, /^[0-9a-f]{32}$/u);
    if (!Number.isSafeInteger(input.counter) || input.counter < 0)
      throw new Error();
    if (!Number.isSafeInteger(input.sentAt) || input.sentAt < 0)
      throw new Error();
    if (
      typeof input.ciphertext !== "string" ||
      input.ciphertext.length > CALL_SIGNAL_MAX_LENGTH
    )
      throw new Error();
    const decoded = decodeEnvelope(base64ToBytes(input.ciphertext));
    const recipientPublic = x25519.getPublicKey(
      input.recipientEncryptionPrivateKey,
    );
    const shared = x25519.getSharedSecret(
      input.recipientEncryptionPrivateKey,
      input.senderEncryptionPublicKey,
    );
    if (shared.every((byte) => byte === 0)) throw new Error();
    const key = hkdf(
      sha256,
      shared,
      HKDF_SALT,
      concat(
        encoder.encode(CALL_SIGNAL_INFO),
        input.senderEncryptionPublicKey,
        recipientPublic,
      ),
      32,
    );
    const aad = encoder.encode(
      `${CALL_SIGNAL_INFO}\n${input.kind}\n${input.callId}\n${input.senderId}\n${input.recipientId}\n${bytesToHex(input.senderEncryptionPublicKey)}\n${bytesToHex(recipientPublic)}\n${input.sentAt}\n${input.counter}`,
    );
    const plaintext = xchacha20poly1305(key, decoded.nonce, aad).decrypt(
      decoded.body,
    );
    if (plaintext.length > CALL_SIGNAL_MAX_PLAINTEXT_BYTES) throw new Error();
    return plaintext;
  } catch {
    throw new DecryptError();
  }
}

export function encryptFileSignal(input: {
  senderEncryptionPrivateKey: Uint8Array;
  recipientEncryptionPublicKey: Uint8Array;
  senderId: string;
  recipientId: string;
  kind: FileSignalKind;
  transferId: string;
  counter: number;
  sentAt: number;
  plaintext: Uint8Array;
}): string {
  checkKey(input.senderEncryptionPrivateKey);
  checkKey(input.recipientEncryptionPublicKey);
  checkIds(input.senderId, input.recipientId);
  if (!(FILE_SIGNAL_KINDS as readonly string[]).includes(input.kind))
    throw new TypeError("Invalid file signal kind");
  checkId(input.transferId, 32, /^[0-9a-f]{32}$/u);
  if (
    !Number.isSafeInteger(input.counter) ||
    input.counter < 0 ||
    !Number.isSafeInteger(input.sentAt) ||
    input.sentAt < 0
  )
    throw new TypeError("Invalid file signal metadata");
  if (
    !(input.plaintext instanceof Uint8Array) ||
    input.plaintext.length > CALL_SIGNAL_MAX_PLAINTEXT_BYTES
  )
    throw new TypeError("Invalid file signal plaintext");
  const senderPublic = x25519.getPublicKey(input.senderEncryptionPrivateKey);
  const shared = x25519.getSharedSecret(
    input.senderEncryptionPrivateKey,
    input.recipientEncryptionPublicKey,
  );
  if (shared.every((byte) => byte === 0))
    throw new TypeError("Invalid X25519 shared secret");
  const key = hkdf(
    sha256,
    shared,
    HKDF_SALT,
    concat(
      encoder.encode(FILE_SIGNAL_INFO),
      senderPublic,
      input.recipientEncryptionPublicKey,
    ),
    32,
  );
  const nonce = randomBytes(NONCE_LENGTH);
  const aad = encoder.encode(
    `${FILE_SIGNAL_INFO}\n${input.kind}\n${input.transferId}\n${input.senderId}\n${input.recipientId}\n${bytesToHex(senderPublic)}\n${bytesToHex(input.recipientEncryptionPublicKey)}\n${input.sentAt}\n${input.counter}`,
  );
  const result = bytesToBase64(
    concat(
      Uint8Array.of(VERSION),
      nonce,
      xchacha20poly1305(key, nonce, aad).encrypt(input.plaintext),
    ),
  );
  if (result.length > CALL_SIGNAL_MAX_LENGTH)
    throw new TypeError("File signal is too large");
  return result;
}

export function decryptFileSignal(input: {
  recipientEncryptionPrivateKey: Uint8Array;
  senderEncryptionPublicKey: Uint8Array;
  senderId: string;
  recipientId: string;
  kind: FileSignalKind;
  transferId: string;
  counter: number;
  sentAt: number;
  ciphertext: string;
}): Uint8Array {
  try {
    checkKey(input.recipientEncryptionPrivateKey);
    checkKey(input.senderEncryptionPublicKey);
    checkIds(input.senderId, input.recipientId);
    if (!(FILE_SIGNAL_KINDS as readonly string[]).includes(input.kind))
      throw new Error();
    checkId(input.transferId, 32, /^[0-9a-f]{32}$/u);
    if (
      !Number.isSafeInteger(input.counter) ||
      input.counter < 0 ||
      !Number.isSafeInteger(input.sentAt) ||
      input.sentAt < 0 ||
      typeof input.ciphertext !== "string" ||
      input.ciphertext.length > CALL_SIGNAL_MAX_LENGTH
    )
      throw new Error();
    const decoded = decodeEnvelope(base64ToBytes(input.ciphertext));
    const recipientPublic = x25519.getPublicKey(
      input.recipientEncryptionPrivateKey,
    );
    const shared = x25519.getSharedSecret(
      input.recipientEncryptionPrivateKey,
      input.senderEncryptionPublicKey,
    );
    if (shared.every((byte) => byte === 0)) throw new Error();
    const key = hkdf(
      sha256,
      shared,
      HKDF_SALT,
      concat(
        encoder.encode(FILE_SIGNAL_INFO),
        input.senderEncryptionPublicKey,
        recipientPublic,
      ),
      32,
    );
    const aad = encoder.encode(
      `${FILE_SIGNAL_INFO}\n${input.kind}\n${input.transferId}\n${input.senderId}\n${input.recipientId}\n${bytesToHex(input.senderEncryptionPublicKey)}\n${bytesToHex(recipientPublic)}\n${input.sentAt}\n${input.counter}`,
    );
    const plaintext = xchacha20poly1305(key, decoded.nonce, aad).decrypt(
      decoded.body,
    );
    if (plaintext.length > CALL_SIGNAL_MAX_PLAINTEXT_BYTES) throw new Error();
    return plaintext;
  } catch {
    throw new DecryptError();
  }
}

export function encryptDeviceLabel(input: {
  historyKey: Uint8Array;
  deviceId: string;
  browser: string;
  os: string;
}): string {
  checkKey(input.historyKey);
  checkId(input.deviceId, 64, /^[0-9a-f]{64}$/u);
  validateDeviceLabelField(input.browser);
  validateDeviceLabelField(input.os);
  const key = hkdf(
    sha256,
    input.historyKey,
    HKDF_SALT,
    encoder.encode(DEVICE_LABEL_INFO),
    32,
  );
  const nonce = randomBytes(NONCE_LENGTH);
  const aad = encoder.encode(`${DEVICE_LABEL_INFO}\n${input.deviceId}`);
  const plaintext = encoder.encode(
    JSON.stringify({
      v: VERSION,
      browser: input.browser,
      os: input.os,
    }),
  );
  const blob = bytesToBase64(
    concat(
      Uint8Array.of(VERSION),
      nonce,
      xchacha20poly1305(key, nonce, aad).encrypt(plaintext),
    ),
  );
  if (blob.length > MAX_DEVICE_LABEL_BLOB_LENGTH)
    throw new TypeError("Device label is too large");
  return blob;
}

export function decryptDeviceLabel(input: {
  historyKey: Uint8Array;
  deviceId: string;
  blob: string;
}): { browser: string; os: string } {
  try {
    checkKey(input.historyKey);
    checkId(input.deviceId, 64, /^[0-9a-f]{64}$/u);
    if (input.blob.length > MAX_DEVICE_LABEL_BLOB_LENGTH)
      throw new Error("Device label is too large");
    const packed = base64ToBytes(input.blob);
    const decoded = decodeEnvelope(packed);
    const key = hkdf(
      sha256,
      input.historyKey,
      HKDF_SALT,
      encoder.encode(DEVICE_LABEL_INFO),
      32,
    );
    const aad = encoder.encode(`${DEVICE_LABEL_INFO}\n${input.deviceId}`);
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        xchacha20poly1305(key, decoded.nonce, aad).decrypt(decoded.body),
      ),
    ) as Record<string, unknown>;
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length !== 3 ||
      value.v !== VERSION
    )
      throw new Error("Invalid device label");
    validateDeviceLabelField(value.browser);
    validateDeviceLabelField(value.os);
    return { browser: value.browser, os: value.os };
  } catch {
    throw new DecryptError();
  }
}

function validateDeviceLabelField(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    Array.from(value).length > 32 ||
    /\p{Cc}/u.test(value)
  )
    throw new TypeError("Invalid device label");
}

function validateContacts(contacts: Record<string, string>): void {
  if (
    !contacts ||
    typeof contacts !== "object" ||
    Array.isArray(contacts) ||
    Object.keys(contacts).length > 1000
  )
    throw new TypeError("Invalid contacts");
  for (const [userId, name] of Object.entries(contacts)) {
    if (
      !/^[0-9a-f]{64}$/u.test(userId) ||
      typeof name !== "string" ||
      name.trim().length === 0 ||
      Array.from(name.trim()).length > 64
    )
      throw new TypeError("Invalid contact");
  }
}

function validateNote(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    Array.from(value).length > 200 ||
    /\p{Cc}/u.test(value)
  )
    throw new TypeError("Invalid contact note");
}

function validateNotes(
  contacts: Record<string, string>,
  notes: Record<string, string>,
): void {
  if (!notes || typeof notes !== "object" || Array.isArray(notes))
    throw new TypeError("Invalid contact notes");
  for (const [userId, note] of Object.entries(notes)) {
    if (!Object.hasOwn(contacts, userId))
      throw new TypeError("Invalid contact note");
    validateNote(note);
  }
}

function randomBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(
    parts.reduce((sum, part) => sum + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function checkKey(key: Uint8Array): void {
  if (!(key instanceof Uint8Array) || key.length !== 32)
    throw new TypeError("Key must be 32 bytes");
}

function checkId(value: string, length: number, pattern: RegExp): void {
  if (
    typeof value !== "string" ||
    value.length !== length ||
    !pattern.test(value)
  )
    throw new TypeError("Invalid identifier");
}

function checkIds(senderId: string, recipientId: string): void {
  checkId(senderId, 64, /^[0-9a-f]{64}$/u);
  checkId(recipientId, 64, /^[0-9a-f]{64}$/u);
}

function checkText(text: string): void {
  if (
    typeof text !== "string" ||
    text.trim().length === 0 ||
    Array.from(text).length > MAX_TEXT_CHARS ||
    encoder.encode(text).length > MAX_TEXT_BYTES
  )
    throw new TypeError("Invalid message text");
}

function checkSentAt(sentAt: number): void {
  if (
    typeof sentAt !== "number" ||
    !Number.isFinite(sentAt) ||
    !Number.isFinite(new Date(sentAt).getTime())
  )
    throw new TypeError("Invalid timestamp");
}

function checkMessageId(value: string): void {
  if (base64ToBytes(value).length !== 16)
    throw new TypeError("Invalid message id");
}

function checkEditRev(rev: number): void {
  if (
    typeof rev !== "number" ||
    !Number.isInteger(rev) ||
    rev < 1 ||
    rev > MAX_EDIT_REV
  )
    throw new TypeError("Invalid edit revision");
}

function decodeEnvelope(packed: Uint8Array): {
  nonce: Uint8Array;
  body: Uint8Array;
} {
  if (packed.length < 1 + NONCE_LENGTH + 16 || packed[0] !== VERSION)
    throw new Error("Invalid envelope");
  return {
    nonce: packed.subarray(1, 1 + NONCE_LENGTH),
    body: packed.subarray(1 + NONCE_LENGTH),
  };
}

function decodePayload(bytes: Uint8Array): { text: string; sentAt: number } {
  const value = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  ) as Record<string, unknown>;
  if (
    value.v !== VERSION ||
    typeof value.text !== "string" ||
    typeof value.sentAt !== "number" ||
    !Number.isFinite(value.sentAt)
  )
    throw new Error("Invalid payload");
  checkText(value.text);
  return { text: value.text, sentAt: value.sentAt };
}

export function signAuth(
  identityPrivateKey: Uint8Array,
  challengeId: string,
  challengeHex: string,
): Uint8Array {
  const message = encoder.encode(
    `messages/v1/auth\n${challengeId}\n${challengeHex}`,
  );
  return ed25519.sign(message, identityPrivateKey);
}

export function signDeviceRegistration(
  identityPrivateKey: Uint8Array,
  challengeId: string,
  challengeHex: string,
  devicePublicKey: Uint8Array,
): Uint8Array {
  const message = encoder.encode(
    `messages/v1/device-register\n${challengeId}\n${challengeHex}\n${deviceIdFromPublicKey(devicePublicKey)}`,
  );
  return ed25519.sign(message, identityPrivateKey);
}

export function verifyDeviceRegistration(
  identityPublicKey: Uint8Array,
  challengeId: string,
  challengeHex: string,
  devicePublicKey: Uint8Array,
  signature: Uint8Array,
): boolean {
  try {
    return ed25519.verify(
      signature,
      encoder.encode(
        `messages/v1/device-register\n${challengeId}\n${challengeHex}\n${deviceIdFromPublicKey(devicePublicKey)}`,
      ),
      identityPublicKey,
    );
  } catch {
    return false;
  }
}

export function signDeviceAuth(
  devicePrivateKey: Uint8Array,
  challengeId: string,
  challengeHex: string,
): Uint8Array {
  const message = encoder.encode(
    `messages/v1/device-auth\n${challengeId}\n${challengeHex}`,
  );
  return ed25519.sign(message, devicePrivateKey);
}

export function verifyDeviceAuth(
  devicePublicKey: Uint8Array,
  challengeId: string,
  challengeHex: string,
  signature: Uint8Array,
): boolean {
  try {
    return ed25519.verify(
      signature,
      encoder.encode(
        `messages/v1/device-auth\n${challengeId}\n${challengeHex}`,
      ),
      devicePublicKey,
    );
  } catch {
    return false;
  }
}

export function verifyAuth(
  identityPublicKey: Uint8Array,
  challengeId: string,
  challengeHex: string,
  signature: Uint8Array,
): boolean {
  try {
    return ed25519.verify(
      signature,
      encoder.encode(`messages/v1/auth\n${challengeId}\n${challengeHex}`),
      identityPublicKey,
    );
  } catch {
    return false;
  }
}

export function signKeyBinding(
  identityPrivateKey: Uint8Array,
  encryptionPublicKey: Uint8Array,
): Uint8Array {
  const prefix = encoder.encode("messages/v1/key-binding\n");
  const message = new Uint8Array(prefix.length + encryptionPublicKey.length);
  message.set(prefix);
  message.set(encryptionPublicKey, prefix.length);
  return ed25519.sign(message, identityPrivateKey);
}

export function verifyKeyBinding(
  identityPublicKey: Uint8Array,
  encryptionPublicKey: Uint8Array,
  signature: Uint8Array,
): boolean {
  try {
    const prefix = encoder.encode("messages/v1/key-binding\n");
    const message = new Uint8Array(prefix.length + encryptionPublicKey.length);
    message.set(prefix);
    message.set(encryptionPublicKey, prefix.length);
    return ed25519.verify(signature, message, identityPublicKey);
  } catch {
    return false;
  }
}
