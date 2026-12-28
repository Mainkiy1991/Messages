import { describe, expect, it } from "vitest";
import {
  DecryptError,
  deriveKeys,
  bytesToHex,
  encryptFileSignal,
  decryptFileSignal,
  encryptCallSignal,
  decryptCallSignal,
} from "./index.js";

const alice = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);
const bob = deriveKeys(
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
);
const aid = bytesToHex(alice.encryption.publicKey);
const bid = bytesToHex(bob.encryption.publicKey);
const base = {
  senderEncryptionPrivateKey: alice.encryption.privateKey,
  recipientEncryptionPublicKey: bob.encryption.publicKey,
  senderId: aid,
  recipientId: bid,
  kind: "offer" as const,
  transferId: "0123456789abcdef0123456789abcdef",
  counter: 0,
  sentAt: 1_700_000_000_000,
  plaintext: new TextEncoder().encode("file offer"),
};
const decrypt = (ciphertext: string, overrides: Record<string, unknown> = {}) =>
  decryptFileSignal({
    recipientEncryptionPrivateKey: bob.encryption.privateKey,
    senderEncryptionPublicKey: alice.encryption.publicKey,
    senderId: aid,
    recipientId: bid,
    kind: "offer",
    transferId: base.transferId,
    counter: 0,
    sentAt: base.sentAt,
    ciphertext,
    ...overrides,
  } as Parameters<typeof decryptFileSignal>[0]);

describe("file signal encryption", () => {
  it("round trips and authenticates every frame field", () => {
    const ciphertext = encryptFileSignal(base);
    expect(decrypt(ciphertext)).toEqual(base.plaintext);
    for (const changed of [
      { kind: "signal" },
      { transferId: "f".repeat(32) },
      { senderId: "f".repeat(64) },
      { recipientId: "f".repeat(64) },
      { counter: 1 },
      { sentAt: base.sentAt + 1 },
    ])
      expect(() => decrypt(ciphertext, changed)).toThrow(DecryptError);
  });
  it("keeps file and call envelopes separate", () => {
    const call = encryptCallSignal({
      ...base,
      kind: "cancel",
      callId: base.transferId,
    });
    expect(() => decrypt(call)).toThrow(DecryptError);
    const file = encryptFileSignal({ ...base, kind: "cancel" });
    expect(() =>
      decryptCallSignal({
        recipientEncryptionPrivateKey: bob.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aid,
        recipientId: bid,
        kind: "cancel",
        callId: base.transferId,
        counter: 0,
        sentAt: base.sentAt,
        ciphertext: file,
      }),
    ).toThrow(DecryptError);
  });
});
