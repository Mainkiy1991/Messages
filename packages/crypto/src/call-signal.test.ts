import { x25519 } from "@noble/curves/ed25519.js";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import {
  CALL_SIGNAL_MAX_LENGTH,
  CALL_SIGNAL_MAX_PLAINTEXT_BYTES,
  DecryptError,
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  decryptCallSignal,
  deriveKeys,
  encryptCallSignal,
  newCallId,
} from "./index.js";

const alice = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);
const bob = deriveKeys(
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
);
const aid = bytesToHex(alice.encryption.publicKey);
const bid = bytesToHex(bob.encryption.publicKey);
const callId = "0123456789abcdef0123456789abcdef";
const plaintext = new TextEncoder().encode("offer payload");
const enc = new TextEncoder();
const salt = new Uint8Array(32);
const shared = x25519.getSharedSecret(
  alice.encryption.privateKey,
  bob.encryption.publicKey,
);
const callSignalKey = hkdf(
  sha256,
  shared,
  salt,
  new Uint8Array([
    ...enc.encode("messages/v1/call-signal"),
    ...alice.encryption.publicKey,
    ...bob.encryption.publicKey,
  ]),
  32,
);
const callSignalAad = enc.encode(
  `messages/v1/call-signal\ninvite\n${callId}\n${aid}\n${bid}\n${bytesToHex(alice.encryption.publicKey)}\n${bytesToHex(bob.encryption.publicKey)}\n1700000000000\n0`,
);

const base = {
  senderEncryptionPrivateKey: alice.encryption.privateKey,
  recipientEncryptionPublicKey: bob.encryption.publicKey,
  senderId: aid,
  recipientId: bid,
  kind: "invite" as const,
  callId,
  counter: 0,
  sentAt: 1_700_000_000_000,
  plaintext,
};

function decrypt(ciphertext: string, overrides: Record<string, unknown> = {}) {
  return decryptCallSignal({
    recipientEncryptionPrivateKey: bob.encryption.privateKey,
    senderEncryptionPublicKey: alice.encryption.publicKey,
    senderId: aid,
    recipientId: bid,
    kind: "invite",
    callId,
    counter: 0,
    sentAt: 1_700_000_000_000,
    ciphertext,
    ...overrides,
  } as Parameters<typeof decryptCallSignal>[0]);
}

describe("call signal encryption", () => {
  it("round-trips a call signal from sender to recipient", () => {
    expect(decrypt(encryptCallSignal(base))).toEqual(plaintext);
  });

  it("uses a fresh nonce for every encryption", () => {
    const first = base64ToBytes(encryptCallSignal(base));
    const second = base64ToBytes(encryptCallSignal(base));
    expect(first.slice(1, 25)).not.toEqual(second.slice(1, 25));
  });

  it("matches the documented key derivation and AAD", () => {
    const packed = base64ToBytes(encryptCallSignal(base));
    expect(packed[0]).toBe(1);
    const nonce = packed.slice(1, 25);
    expect(
      xchacha20poly1305(callSignalKey, nonce, callSignalAad).decrypt(
        packed.slice(25),
      ),
    ).toEqual(plaintext);

    const manualNonce = new Uint8Array(24).fill(9);
    const manualCiphertext = xchacha20poly1305(
      callSignalKey,
      manualNonce,
      callSignalAad,
    ).encrypt(plaintext);
    const manualPacked = bytesToBase64(
      new Uint8Array([1, ...manualNonce, ...manualCiphertext]),
    );
    expect(decrypt(manualPacked)).toEqual(plaintext);
  });
  it("allows an empty plaintext", () => {
    const ciphertext = encryptCallSignal({
      ...base,
      plaintext: new Uint8Array(),
    });
    expect(decrypt(ciphertext)).toEqual(new Uint8Array());
  });

  it("fits the maximum plaintext within CALL_SIGNAL_MAX_LENGTH", () => {
    const ciphertext = encryptCallSignal({
      ...base,
      plaintext: new Uint8Array(CALL_SIGNAL_MAX_PLAINTEXT_BYTES),
    });
    expect(ciphertext.length).toBe(15076);
    expect(ciphertext.length).toBeLessThanOrEqual(CALL_SIGNAL_MAX_LENGTH);
  });

  it("rejects a plaintext over the limit", () => {
    expect(() =>
      encryptCallSignal({
        ...base,
        plaintext: new Uint8Array(CALL_SIGNAL_MAX_PLAINTEXT_BYTES + 1),
      }),
    ).toThrow(TypeError);
  });

  it("rejects invalid arguments when encrypting", () => {
    const invalidInputs = [
      { kind: "other" },
      { callId: "A".repeat(32) },
      { counter: -1 },
      { counter: 0.5 },
      { sentAt: Number.MAX_SAFE_INTEGER + 1 },
      { senderEncryptionPrivateKey: new Uint8Array(31) },
      { senderId: "bad" },
    ];
    for (const invalid of invalidInputs) {
      expect(() =>
        encryptCallSignal({ ...base, ...invalid } as Parameters<
          typeof encryptCallSignal
        >[0]),
      ).toThrow(TypeError);
    }
  });

  it("reports invalid arguments when decrypting as a decrypt error", () => {
    const ciphertext = encryptCallSignal(base);
    expect(decrypt(ciphertext)).toEqual(plaintext);

    const invalidInputs: Record<string, unknown>[] = [
      { kind: "other" },
      { callId: "A".repeat(32) },
      { counter: -1 },
      { counter: 0.5 },
      { sentAt: -1 },
      { ciphertext: 123 },
      { ciphertext: "A".repeat(CALL_SIGNAL_MAX_LENGTH + 1) },
      { recipientId: "bad" },
    ];
    for (const override of invalidInputs) {
      expect(() => decrypt(ciphertext, override)).toThrow(DecryptError);
    }
  });
  it("cannot be decrypted with the wrong recipient key", () => {
    const ciphertext = encryptCallSignal(base);
    expect(() =>
      decryptCallSignal({
        recipientEncryptionPrivateKey: alice.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aid,
        recipientId: bid,
        kind: "invite",
        callId,
        counter: 0,
        sentAt: 1_700_000_000_000,
        ciphertext,
      }),
    ).toThrow(DecryptError);
  });

  it("rejects a tampered ciphertext", () => {
    const packed = base64ToBytes(encryptCallSignal(base));
    packed[packed.length - 1] ^= 1;
    expect(() => decrypt(bytesToBase64(packed))).toThrow(DecryptError);
  });

  it("binds every associated field", () => {
    const ciphertext = encryptCallSignal(base);
    expect(decrypt(ciphertext)).toEqual(plaintext);
    const changed = [
      { kind: "accept" },
      { callId: "f".repeat(32) },
      { counter: 1 },
      { sentAt: 1_700_000_000_001 },
      { senderId: "f".repeat(64) },
      { recipientId: "f".repeat(64) },
    ];
    for (const override of changed) {
      expect(() => decrypt(ciphertext, override)).toThrow(DecryptError);
    }
  });

  it("does not decrypt as a reflected message", () => {
    const forward = encryptCallSignal(base);
    expect(() =>
      decryptCallSignal({
        recipientEncryptionPrivateKey: alice.encryption.privateKey,
        senderEncryptionPublicKey: bob.encryption.publicKey,
        senderId: bid,
        recipientId: aid,
        kind: "invite",
        callId,
        counter: 0,
        sentAt: 1_700_000_000_000,
        ciphertext: forward,
      }),
    ).toThrow(DecryptError);
    const reverse = encryptCallSignal({
      ...base,
      senderEncryptionPrivateKey: bob.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: bid,
      recipientId: aid,
    });
    expect(
      decryptCallSignal({
        recipientEncryptionPrivateKey: alice.encryption.privateKey,
        senderEncryptionPublicKey: bob.encryption.publicKey,
        senderId: bid,
        recipientId: aid,
        kind: "invite",
        callId,
        counter: 0,
        sentAt: 1_700_000_000_000,
        ciphertext: reverse,
      }),
    ).toEqual(plaintext);
  });

  it("rejects an unsupported version byte", () => {
    const packed = base64ToBytes(encryptCallSignal(base));
    packed[0] = 7;
    expect(() => decrypt(bytesToBase64(packed))).toThrow(DecryptError);
  });

  it("creates unique 32-character hex call ids", () => {
    const first = newCallId();
    const second = newCallId();
    expect(first).toMatch(/^[0-9a-f]{32}$/u);
    expect(second).toMatch(/^[0-9a-f]{32}$/u);
    expect(first).not.toBe(second);
  });
});
