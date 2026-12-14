import { describe, expect, it, vi } from "vitest";
import {
  bytesToHex,
  decryptTextMessage,
  deriveKeys,
  newReplayMessageId,
  signKeyBinding,
  validateReplyTo,
} from "@messages/crypto";
import { ChatController } from "./chat-controller.js";
import {
  canForward,
  canReplyTo,
  makeReplyPreview,
  resolveQuote,
} from "./reply.js";

const alice = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);
const bob = deriveKeys(
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
);
const aliceId = bytesToHex(alice.identity.publicKey);
const bobId = bytesToHex(bob.identity.publicKey);

class ReplyTestSocket extends EventTarget {
  sent: string[] = [];

  send(value: string) {
    this.sent.push(value);
  }

  open() {
    this.dispatchEvent(new Event("open"));
  }

  frame(value: unknown) {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(value) }),
    );
  }

  close(code = 1000) {
    const event = new Event("close");
    Object.defineProperty(event, "code", { value: code });
    this.dispatchEvent(event);
  }
}

describe("makeReplyPreview", () => {
  it("trims and collapses whitespace including line breaks", () => {
    expect(makeReplyPreview(" \n first\t\n second \r ")).toBe("first second");
    expect(makeReplyPreview(" \t\n ")).toBe("");
  });

  it("limits output to 120 Unicode code points without splitting emoji", () => {
    const preview = makeReplyPreview(`${"a".repeat(119)}😀tail`);
    expect(Array.from(preview)).toHaveLength(120);
    expect(preview).toBe(`${"a".repeat(119)}😀`);
    expect(makeReplyPreview("😀".repeat(121))).toBe("😀".repeat(120));
  });

  it("preserves joiners and removes forbidden characters", () => {
    expect(makeReplyPreview("👩‍💻 🏳️‍🌈 👨‍👩‍👧")).toBe("👩‍💻 🏳️‍🌈 👨‍👩‍👧");
    expect(makeReplyPreview("می‌خواهم")).toBe("می‌خواهم");
    expect(makeReplyPreview("a\u202eb\u200bc\u0001d")).toBe("abcd");
  });

  it("only produces previews accepted by reply-reference validation", () => {
    const samples = [
      "👩‍💻 🏳️‍🌈 👨‍👩‍👧",
      "می‌خواهم",
      "مرحبا بالعالم",
      "a\u0001b\u202ec\u200bd",
      "\u202e\u200b\u0001",
      "हिन्दी नमस्ते",
    ];
    for (const text of samples) {
      const preview = makeReplyPreview(text);
      if (preview.length === 0) continue;
      expect(() =>
        validateReplyTo({
          id: newReplayMessageId(),
          author: "other",
          preview,
        }),
      ).not.toThrow();
    }
  });
});

describe("canReplyTo", () => {
  const message = {
    id: "server-row",
    replayId: newReplayMessageId(),
    text: "message",
  };

  it("allows an ordinary message with a server ID", () => {
    expect(canReplyTo(message)).toBe(true);
  });

  it.each([
    ["no replay ID", { replayId: undefined }],
    ["deleted", { deleted: true }],
    ["decrypt failure", { decryptFailed: true }],
    ["empty text", { text: " \n " }],
    ["text with no allowed preview characters", { text: "\u202e\u200b\u0001" }],
    [
      "not yet assigned a server ID",
      { id: "client-id", clientMsgId: "client-id" },
    ],
    ["missing ID", { id: "" }],
  ])("rejects a message that is %s", (_reason, overrides) => {
    expect(canReplyTo({ ...message, ...overrides })).toBe(false);
  });
});

describe("canForward", () => {
  const message = { text: "message" };

  it("allows a message with local text, including a v1 row", () => {
    expect(canForward(message)).toBe(true);
    expect(canForward({ text: "legacy without replay id" })).toBe(true);
  });

  it.each([
    ["empty text", { text: "" }],
    ["blank text", { text: " \n\t " }],
    ["deleted", { text: "message", deleted: true }],
    ["decrypt failure", { text: "message", decryptFailed: true }],
    ["deleted and failed", { text: "", deleted: true, decryptFailed: true }],
  ])("rejects a message that is %s", (_reason, overrides) => {
    expect(canForward({ ...message, ...overrides })).toBe(false);
  });
});

describe("resolveQuote", () => {
  const ref = {
    id: "source-replay-id",
    author: "self" as const,
    preview: "stale quoted text",
  };
  const source = {
    replayId: ref.id,
    direction: "out" as const,
    text: "updated source text",
  };
  const labels = { myLabel: "You", peerLabel: "Bob" };

  it("uses the current local text for an available own message", () => {
    expect(
      resolveQuote({
        ref,
        replyDirection: "out",
        messages: [source],
        ...labels,
      }),
    ).toEqual({
      kind: "text",
      authorLabel: "You",
      text: "updated source text",
    });
  });

  it("hides preview text when the locally found message was deleted", () => {
    expect(
      resolveQuote({
        ref,
        replyDirection: "out",
        messages: [{ ...source, deleted: true, text: "" }],
        ...labels,
      }),
    ).toEqual({ kind: "deleted", authorLabel: "You" });
  });

  it("does not reveal a missing own message's quoted preview", () => {
    expect(
      resolveQuote({
        ref,
        replyDirection: "out",
        messages: [],
        ...labels,
      }),
    ).toEqual({ kind: "missing", authorLabel: "You" });
  });

  it("uses a peer author's preview when the original is not loaded", () => {
    expect(
      resolveQuote({
        ref: { ...ref, author: "other", preview: "peer preview" },
        replyDirection: "out",
        messages: [],
        ...labels,
      }),
    ).toEqual({ kind: "text", authorLabel: "Bob", text: "peer preview" });
  });

  it.each([
    ["out", "self", "You"],
    ["out", "other", "Bob"],
    ["in", "self", "Bob"],
    ["in", "other", "You"],
  ] as const)(
    "maps reply direction %s and author %s to %s",
    (replyDirection, author, authorLabel) => {
      expect(
        resolveQuote({
          ref: { ...ref, author },
          replyDirection,
          messages: [],
          ...labels,
        }).authorLabel,
      ).toBe(authorLabel);
    },
  );

  it("does not match a message with the same replay ID from the wrong author", () => {
    expect(
      resolveQuote({
        ref,
        replyDirection: "out",
        messages: [{ ...source, direction: "in" }],
        ...labels,
      }),
    ).toEqual({ kind: "missing", authorLabel: "You" });
  });

  it("treats saved-message authors as self regardless of reply direction", () => {
    expect(
      resolveQuote({
        ref,
        replyDirection: "in",
        messages: [source],
        ...labels,
        isSavedChat: true,
      }),
    ).toEqual({
      kind: "text",
      authorLabel: "You",
      text: "updated source text",
    });
  });
});

describe("sending replies with joiners", () => {
  it("sends a sanitized emoji preview unchanged to the peer and locally", async () => {
    const socket = new ReplyTestSocket();
    const controller = new ChatController(
      alice,
      aliceId,
      {
        token: "reply-test",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: aliceId,
      },
      {
        fetchPeerKeys: async () => ({
          userId: bobId,
          encryptionPublicKey: bytesToHex(bob.encryption.publicKey),
          keyBindingSignature: bytesToHex(
            signKeyBinding(bob.identity.privateKey, bob.encryption.publicKey),
          ),
        }),
        socketFactory: () => socket,
        getConversations: async () => ({ conversations: [] }),
        getContacts: async () => ({ version: "0", blob: null }),
        getHistory: async () => ({ messages: [], hasMore: false }),
        outbox: {
          list: async () => [],
          put: async () => undefined,
          remove: async () => undefined,
          clear: async () => undefined,
        },
      },
    );

    controller.start();
    await vi.waitFor(() => expect(socket).toBeDefined());
    socket.open();
    socket.frame({ type: "auth_ok" });
    await vi.waitFor(() =>
      expect(controller.getSnapshot().connectionState).toBe("connected"),
    );
    await controller.openChat(bobId);
    const replyTo = {
      id: newReplayMessageId(),
      author: "other" as const,
      preview: makeReplyPreview("Question about 👩‍💻"),
    };
    await controller.sendText("answer", replyTo);

    expect(controller.getSnapshot().error).toBe("");
    expect(
      controller.getSnapshot().chats.find((chat) => chat.peerId === bobId)
        ?.messages[0]?.replyTo,
    ).toEqual(replyTo);
    const sentFrame = socket.sent
      .map((value) => JSON.parse(value) as Record<string, unknown>)
      .find((value) => value.type === "send");
    expect(sentFrame).toBeDefined();
    expect(
      decryptTextMessage({
        recipientEncryptionPrivateKey: bob.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aliceId,
        recipientId: bobId,
        ciphertext: sentFrame!.ciphertext as string,
      }).replyTo,
    ).toEqual(replyTo);
    controller.stop();
  });
});
