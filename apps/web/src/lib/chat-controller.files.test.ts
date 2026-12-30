import { describe, expect, it, vi } from "vitest";
import { bytesToHex, deriveKeys, encryptFileSignal } from "@messages/crypto";
import { ChatController } from "./chat-controller.js";
import { encodeFileEnvelope } from "./file-envelope.js";
import type { ServerSession } from "../session.js";
import { ApiError, type UserKeys } from "./api.js";

const alice = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);
const bob = deriveKeys(
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
);
const aliceId = bytesToHex(alice.identity.publicKey),
  bobId = bytesToHex(bob.identity.publicKey);
const session: ServerSession = {
  token: "test-token",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  userId: aliceId,
};
class Socket extends EventTarget {
  sent: string[] = [];
  send(value: string) {
    this.sent.push(value);
  }
  close() {}
  open() {
    this.dispatchEvent(new Event("open"));
  }
  frame(value: unknown) {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(value) }),
    );
  }
}
function keys(k: typeof bob): UserKeys {
  return {
    userId: bytesToHex(k.identity.publicKey),
    encryptionPublicKey: bytesToHex(k.encryption.publicKey),
    keyBindingSignature: bytesToHex(awaitlessSign(k)),
  };
}
function awaitlessSign(k: typeof bob) {
  return signKeyBinding(k.identity.privateKey, k.encryption.publicKey);
}
import { signKeyBinding } from "@messages/crypto";
function create() {
  const socket = new Socket();
  const controller = new ChatController(alice, aliceId, session, {
    login: async () => session,
    fetchPeerKeys: async (id) => {
      if (id === bobId) return keys(bob);
      throw new ApiError(404, "not_found");
    },
    socketFactory: () => socket,
  });
  return { controller, socket };
}
async function authenticate(socket: Socket) {
  await new Promise((resolve) => setTimeout(resolve, 0));
  socket.open();
  socket.frame({ type: "auth_ok", userId: aliceId });
  await new Promise((resolve) => setTimeout(resolve, 0));
}
function incoming() {
  const transferId = "0123456789abcdef0123456789abcdef",
    sentAt = Date.now();
  return {
    type: "file_signal",
    kind: "offer",
    transferId,
    from: bobId,
    counter: 0,
    sentAt,
    ciphertext: encryptFileSignal({
      senderEncryptionPrivateKey: bob.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: bobId,
      recipientId: aliceId,
      kind: "offer",
      transferId,
      counter: 0,
      sentAt,
      plaintext: encodeFileEnvelope({
        v: 1,
        type: "offer",
        name: "draft.txt",
        size: 10,
      }),
    }),
  };
}

describe("ChatController files", () => {
  it("notifies file listeners and stops notifying after unsubscribe", async () => {
    const f = create();
    const states: string[] = [];
    const unsubscribe = f.controller.subscribeFiles((state) =>
      states.push(state.phase),
    );
    f.controller.start();
    await authenticate(f.socket);
    f.socket.frame(incoming());
    await vi.waitFor(() => expect(states).toContain("incoming"));
    expect(f.controller.files.accept()).toBe(true);
    expect(states).toContain("accepted");
    unsubscribe();
    f.controller.stop();
    expect(states.at(-1)).toBe("accepted");
  });

  it("routes incoming offers to files and resets a transfer on stop", async () => {
    const f = create();
    f.controller.start();
    await authenticate(f.socket);
    f.socket.frame(incoming());
    await vi.waitFor(() =>
      expect(f.controller.files.getState()).toMatchObject({
        phase: "incoming",
        peerId: bobId,
        name: "draft.txt",
      }),
    );
    expect(f.controller.files.accept()).toBe(true);
    expect(f.controller.files.getState().phase).toBe("accepted");
    f.controller.stop();
    expect(f.controller.files.getState()).toEqual({ phase: "idle" });
  });
});
