import { afterEach, describe, expect, it, vi } from "vitest";
import * as cryptoModule from "@messages/crypto";
import {
  bytesToHex,
  decryptContactBook,
  decryptContactBookFull,
  decryptHistoryEntry,
  decryptTextMessage,
  deriveKeys,
  encryptContactBook,
  encryptDeviceLabel,
  encryptHistoryEntry,
  encryptTextMessage,
  newReplayMessageId,
  signKeyBinding,
  deriveProfileKey,
  encryptProfile,
  wrapProfileKey,
  unwrapProfileKey,
} from "@messages/crypto";
import {
  ApiError,
  DeviceRevokedError,
  type ContactBookResponse,
  type UserKeys,
} from "./api.js";
import {
  ChatController,
  chatPreview,
  contactLabel,
  isClearedChat,
  mergeMessages,
  unreadAfterHistoryMerge,
  type ChatControllerDependencies,
  type ChatMessage,
} from "./chat-controller.js";
import type { IncomingFrame, OutgoingFrame } from "./websocket.js";
import type { ServerSession } from "../session.js";

const alice = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);
const bob = deriveKeys(
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
);
const charlie = deriveKeys(
  "letter advice cage absurd amount doctor acoustic avoid letter advice cage above",
);
const aliceId = bytesToHex(alice.identity.publicKey);
const bobId = bytesToHex(bob.identity.publicKey);
const charlieId = bytesToHex(charlie.identity.publicKey);
const future = () => new Date(Date.now() + 60_000).toISOString();
const session = (token: string): ServerSession => ({
  token,
  expiresAt: future(),
  userId: aliceId,
});

async function loadContactBook(
  controller: ChatController,
  token = "token",
): Promise<void> {
  await (
    controller as unknown as { loadContacts(token: string): Promise<void> }
  ).loadContacts(token);
}

function contactController(
  contacts: Record<string, string> = {},
  notes: Record<string, string> = {},
  deps: Partial<ChatControllerDependencies> = {},
) {
  return new ChatController(alice, aliceId, session("token"), {
    getContacts: async () => ({
      version: "1",
      blob: encryptContactBook({
        historyKey: alice.historyKey,
        contacts,
        notes,
      }),
    }),
    fetchPeerKeys: async (peerId) => {
      if (peerId === bobId) return userKeys(bob);
      if (peerId === charlieId) return userKeys(charlie);
      throw new ApiError(404, "not_found");
    },
    putContacts: async () => ({ version: "2" }),
    ...deps,
  });
}
const legacyNonTextCiphertexts = {
  edit: "AgEBAQEBAQEBAQEBAQEBAQGWs+NWSWulnCPh1jBKTyyajaskYk+GViejcKwpEwTAw8A/HPT2Y+ftzYNVQUOw76y8Db1ijPQlaiy1TE1L+rV11EIXgnKXuRqBI/k8bsPLWje/+EscVo+5O2ulkC+GbN9xGILghFze93cduzSMiyEzb4jPHDdGypmY0hmhi3WFlZe+U2TjjDvVL24OmFloJTrwWZv+wvORKnAM3GEO8N3WNnSKXmlC1SXjEgJ6TW+x0NC0",
  delete_request:
    "AgEBAQEBAQEBAQEBAQEBAQGhnARIQpsNtmdZ27i0PwuAKTt8vsYI7Yh/0+MhCM2H/RV40AZFsYrDFS9WDAeV0ESYLALPDG7kOKLmR+AdtnfFYdSFpeKAXcs40kDcand+IFpKuYEi6+HtNF1ogrbtAPaZyHTcDH7PtZxbFWHig4FUnkvJu3cxPI2ZKpVVKFn1dNT5AshLLe1BMnKYRu1G0YzYh/G9L+8r5u+xW4kcUbYH/p8=",
  delete_answer:
    "AgEBAQEBAQEBAQEBAQEBAQHWhZZjrgppFGMKODjVhbwHNv1eruyP++GgSzvmBRs1YQaxHHuVOpoMOvArAj1fUcqjRRse/2Juo+h01LMGMHn5miakHNg074MG/LKr/uG5283h+1jLVB5LmIVOPRuwUpXK1fw1otlzGfkQGNufG1DqiZ8YHEf42UPRnrjdGOnyFn8RVsd0ZbXBR9Eb4SxVvppuJhKApykiQQ1dpuhw17gjBzd/Pr6YMnI4+5WK/cK0",
};
const legacyProtocolRows = {
  edit: {
    clientMsgId: "11111111111111111111111111111111",
    ciphertext:
      "AhERERERERERERERERERERGc2nPm60mI/r5fH0gPpkc8bbYRFdHwd1BipmagyiwpksDMvbgTySIkRCc8/+NpmI5Gd2/ZK+6ge79fu25LNwhk8mkEJWCGpP1jW2m0Dk40AooCTUiQ88fCA71nwv9DZZRevbl7+C9znDDAQKFLknbjLsZ7BDGXvcyypQHOdOlzJJqor/MDabTbjHBX9i1NRYup1dinnhC3+99E3nuUioGegBdwof09rZfQgj/LYrJTmx27ueYM",
    senderCopy:
      "AhERERERERERERERERERERFfBQO0jLpe478Nr73TkmhvGodc+x7uhVbunh3PYWO/6LMrsWlDLd3+j1wWfmHIuae2zBvM9XnDlryjGKtqWT2j1yYEj8SRpK83G9HewcA+9Ti+KXihb1PR3dctSi5q/kvZgK7MjRVrEQ8OvtB0B2inkMSrH1E7BjQEOLl8qdXiVj5Ptni5Qr/yAs7tbcZuRYH+57/Uz4VZRma3/6KXexdEEZQSnf3cH70XbR9NctOegmf0ZIsw",
  },
  delete_request: {
    clientMsgId: "22222222222222222222222222222222",
    ciphertext:
      "AiIiIiIiIiIiIiIiIiIiIiLdb1ZGReLo4ckiUz3lWKt/k3d+dSpAxl90Ph7XH0o1Yk5CN4opWAqrknQlXkobgqO52qoq2cySSZHIkcYSLAR2gIMASDwAbNBP2AjoiuPmLyXLo2nWnHe0VWqZaHLQ1+plZybV9/cOigQWqK2GsgRm89HZ+2jgpAWIIqklEX+2CberKkAWHSA8aMmPwzn50HIn4xBaHZeDXXBmgCb06JhRngg=",
    senderCopy:
      "AiIiIiIiIiIiIiIiIiIiIiJroes0Z5oZlO4OU1Y8tfM77H5SEDNNhfAYgY7jTOV7hyeFCHIF3q4iAo2ceapWALSX1mm8YEQvSoRqXSYLkj4XVIKzWyf11HjS1vadiYVM09JnpO3G/oYZIuXqgMUQRb399EwTbcfoHJRakX+D7/PT3cSy7vW5lsCIOLVUf+MrkwMPDWx/btwNNOQ9vQeZAObdiUaoImq0TSX6YInlAVuhKr8=",
  },
  delete_answer: {
    clientMsgId: "33333333333333333333333333333333",
    ciphertext:
      "AjMzMzMzMzMzMzMzMzMzMzPFcpJNdJg0pa8l2UvqKdccmPEGTlEFRpL9ejBcoZ7xxHI2157F/raIJ5krIEfarQLi4BQs7AxwTAFNVYoY3j/gQ3xRMTa9BE0pyI8MnFS3W+bq8UYJxlc+oPp1tFaUYSMq3WC7ykz5nQYqbQoDbX7a4sTNhNeZJdhhyp85DCpK/9acNj28mb/FiDQ9M7+kjpKgID2W8vK5TSwx3h0JpbOetG/oD6+5wZ2KPe/jLLxc",
    senderCopy:
      "AjMzMzMzMzMzMzMzMzMzMzNxKw9M4AwSirQiXKMFjq+QJakYQ6sFceLqGGs2usxGUiuxcZuktZMpJkMxcp+dNtPWDKzHuQc4LklYwy6KaDXNi2B5jwdD+vSFBil97EGoL69zq5RFrlOHAKcqTXkAFaGIHQbbGF41hUFhnXtirpx2tfck5UYgG89uNnsZ0aOIEcAEN4DhsOl+hE3SqXgw8czFO8MSkzBtsSCxg/IJR5RI6ZRe6c6CijizwDyjwxMY",
  },
};
const userKeys = (keys: typeof alice): UserKeys => ({
  userId: bytesToHex(keys.identity.publicKey),
  encryptionPublicKey: bytesToHex(keys.encryption.publicKey),
  keyBindingSignature: bytesToHex(
    signKeyBinding(keys.identity.privateKey, keys.encryption.publicKey),
  ),
});

class TestSocket extends EventTarget {
  sent: string[] = [];
  failSend = false;
  send(frame: string) {
    if (this.failSend) throw new TypeError("Network unavailable");
    this.sent.push(frame);
  }
  close(code = 1000) {
    const event = new Event("close");
    Object.defineProperty(event, "code", { value: code });
    this.dispatchEvent(event);
  }
  open() {
    this.dispatchEvent(new Event("open"));
  }
  frame(value: unknown) {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(value) }),
    );
  }
  decoded() {
    return this.sent.map(
      (frame) => JSON.parse(frame) as Record<string, unknown>,
    );
  }
}

async function waitFor(
  predicate: () => boolean,
  timeout = 1000,
): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeout)
      throw new Error("Timed out waiting for test condition");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function makeController(
  options: {
    keys?: typeof alice;
    userId?: string;
    userKeys?: (peerId: string, token: string) => Promise<UserKeys>;
    initialSession?: ServerSession | null;
    login?: () => Promise<ServerSession>;
    socketFactory?: (url: string) => TestSocket;
    sendTimeoutMs?: number;
    deferOutgoingUntilConversations?: boolean;
    setTimer?: typeof setTimeout;
    clearTimer?: typeof clearTimeout;
    random?: () => number;
    logout?: (token: string) => Promise<void>;
    getConversations?: ChatControllerDependencies["getConversations"];
    deleteConversation?: ChatControllerDependencies["deleteConversation"];
    eraseConversation?: ChatControllerDependencies["eraseConversation"];
    getContacts?: ChatControllerDependencies["getContacts"];
    getDevices?: ChatControllerDependencies["getDevices"];
    revokeDevice?: ChatControllerDependencies["revokeDevice"];
    revokeOtherDevices?: ChatControllerDependencies["revokeOtherDevices"];
    getHistory?: ChatControllerDependencies["getHistory"];
    getHistoryAfter?: ChatControllerDependencies["getHistoryAfter"];
    getHistoryChangedAfter?: ChatControllerDependencies["getHistoryChangedAfter"];
    updateMessage?: ChatControllerDependencies["updateMessage"];
    deleteMessage?: ChatControllerDependencies["deleteMessage"];
    outbox?: ChatControllerDependencies["outbox"];
    isVisible?: () => boolean;
    now?: () => number;
    onDeviceRevoked?: () => void | Promise<void>;
  } = {},
) {
  const sockets: TestSocket[] = [];
  const tokens: string[] = [];
  let loginCount = 0;
  const controller = new ChatController(
    options.keys ?? alice,
    options.userId ?? aliceId,
    options.initialSession ?? null,
    {
      login: async () => {
        loginCount++;
        return options.login ? options.login() : session(`token-${loginCount}`);
      },
      fetchPeerKeys: async (peerId, token) => {
        tokens.push(token);
        if (options.userKeys) return options.userKeys(peerId, token);
        if (peerId === bobId) return userKeys(bob);
        if (peerId === charlieId) return userKeys(charlie);
        if (peerId === aliceId) return userKeys(alice);
        throw new ApiError(404, "not_found");
      },
      socketFactory: (url) => {
        const socket = options.socketFactory?.(url) ?? new TestSocket();
        sockets.push(socket);
        return socket;
      },
      sendTimeoutMs: options.sendTimeoutMs,
      deferOutgoingUntilConversations: options.deferOutgoingUntilConversations,
      setTimer: options.setTimer,
      clearTimer: options.clearTimer,
      random: options.random,
      logout: options.logout,
      getConversations: options.getConversations,
      deleteConversation: options.deleteConversation,
      eraseConversation: options.eraseConversation,
      getContacts: options.getContacts,
      getDevices: options.getDevices,
      revokeDevice: options.revokeDevice,
      revokeOtherDevices: options.revokeOtherDevices,
      getHistory: options.getHistory,
      getHistoryAfter: options.getHistoryAfter,
      getHistoryChangedAfter: options.getHistoryChangedAfter,
      updateMessage: options.updateMessage,
      deleteMessage: options.deleteMessage,
      outbox: options.outbox,
      isVisible: options.isVisible,
      now: options.now,
      onDeviceRevoked: options.onDeviceRevoked,
    },
  );
  return { controller, sockets, tokens, getLoginCount: () => loginCount };
}

async function authenticate(socket: TestSocket, userId = aliceId) {
  socket.open();
  socket.frame({ type: "auth_ok", userId });
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function deliverFrame(controller: ChatController, frame: IncomingFrame) {
  const handleFrame = (
    controller as unknown as {
      handleFrame(frame: IncomingFrame): Promise<void>;
    }
  ).handleFrame.bind(controller);
  return handleFrame(frame);
}

function chatFor(controller: ChatController, peerId: string) {
  return controller.getSnapshot().chats.find((chat) => chat.peerId === peerId);
}

function queuedFrame(
  peerId: string,
  clientMsgId: string,
  text: string,
): OutgoingFrame {
  return {
    type: "send",
    clientMsgId,
    to: peerId,
    ciphertext: "Y2lwaGVy",
    senderCopy: encryptHistoryEntry({
      historyKey: alice.historyKey,
      senderId: aliceId,
      clientMsgId,
      peerId,
      text,
      sentAt: Date.now(),
    }),
  };
}

function makeOutbox(initial: OutgoingFrame[] = []) {
  const queued = initial.slice();
  const store: ChatControllerDependencies["outbox"] = {
    list: async () => queued.slice(),
    put: async (_userId, frame) => {
      if (!queued.some((item) => item.clientMsgId === frame.clientMsgId))
        queued.push(frame);
    },
    remove: async (_userId, id) => {
      const index = queued.findIndex((frame) => frame.clientMsgId === id);
      if (index >= 0) queued.splice(index, 1);
    },
    removeForPeer: async (_userId, peerId) => {
      for (let index = queued.length - 1; index >= 0; index--)
        if (queued[index]?.to === peerId) queued.splice(index, 1);
    },
    clear: async () => {
      queued.length = 0;
    },
  };
  return { queued, store };
}

describe("ChatController", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("continues to display v1 messages without a type discriminator", async () => {
    const f = makeController({
      keys: bob,
      userId: bobId,
      initialSession: { ...session("token-b"), userId: bobId },
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!, bobId);
    await f.controller.openChat(aliceId);
    f.sockets[0]!.frame({
      type: "message",
      id: "legacy-row",
      from: aliceId,
      seq: "1",
      ciphertext:
        "AQICAgICAgICAgICAgICAgICAgICAgICAgeF2KPOnZtjgFOw3w6S1atAt23V1Swl41qiLEmNa16oSRlJ546e4gHvOOIaDBqDcVAtlbJhAb5xyeG/3VW7Ggo/Wf0N7IQQ5x1TZRM=",
      createdAt: new Date().toISOString(),
    });
    await waitFor(
      () =>
        f.controller.getSnapshot().chats.find((chat) => chat.peerId === aliceId)
          ?.messages[0]?.text === "Тест vector 👋",
    );
    expect(f.controller.getSnapshot().chats[0]?.messages[0]?.text).toBe(
      "Тест vector 👋",
    );
    expect(f.controller.getSnapshot().chats[0]?.messages[0]?.createdAt).toBe(
      new Date(1_700_000_000_000).toISOString(),
    );
    f.controller.stop();
  });

  it("preserves sending → sent → delivered and never downgrades on late sent", async () => {
    const f = makeController({ initialSession: session("token-a") });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await f.controller.sendText("hello");
    let message = f.controller.getSnapshot().chats[0]!.messages[0]!;
    expect(message.status).toBe("sending");
    const clientMsgId = message.clientMsgId!;
    f.sockets[0]!.frame({
      type: "sent",
      clientMsgId,
      id: "00000000-0000-4000-8000-000000000001",
      createdAt: new Date().toISOString(),
    });
    await waitFor(
      () => f.controller.getSnapshot().chats[0]!.messages[0]!.status === "sent",
    );
    f.sockets[0]!.frame({ type: "delivered", clientMsgId });
    await waitFor(
      () =>
        f.controller.getSnapshot().chats[0]!.messages[0]!.status ===
        "delivered",
    );
    f.sockets[0]!.frame({
      type: "sent",
      clientMsgId,
      id: "00000000-0000-4000-8000-000000000001",
      createdAt: new Date().toISOString(),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    message = f.controller.getSnapshot().chats[0]!.messages[0]!;
    expect(message.status).toBe("delivered");
    f.controller.stop();
  });

  it("sends a reply reference to the peer and in the local sender copy", async () => {
    const f = makeController({ initialSession: session("token-reply") });
    const replyTo = {
      id: newReplayMessageId(),
      author: "other" as const,
      preview: "quoted message",
    };
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await f.controller.sendText("answer", replyTo);

    const message = chatFor(f.controller, bobId)!.messages[0]!;
    expect(message.replyTo).toEqual(replyTo);
    const frame = f.sockets[0]!.decoded().find((item) => item.type === "send")!;
    expect(
      decryptTextMessage({
        recipientEncryptionPrivateKey: bob.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aliceId,
        recipientId: bobId,
        ciphertext: frame.ciphertext as string,
      }).replyTo,
    ).toEqual(replyTo);
    expect(
      decryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId: frame.clientMsgId as string,
        senderId: aliceId,
        peerId: bobId,
        entry: frame.senderCopy as string,
      }).replyTo,
    ).toEqual(replyTo);
    f.controller.stop();
  });

  it("creates an outgoing sent message from own_message", async () => {
    const f = makeController({ initialSession: session("token-own") });
    const clientMsgId = "11111111111111111111111111111111";
    const replayId = newReplayMessageId();
    const sentAt = 1_700_000_000_000;
    const replyTo = {
      id: newReplayMessageId(),
      author: "self" as const,
      preview: "my earlier message",
    };
    await deliverFrame(f.controller, {
      type: "own_message",
      id: "00000000-0000-4000-8000-000000000001",
      to: bobId,
      clientMsgId,
      senderCopy: encryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId,
        peerId: bobId,
        senderId: aliceId,
        messageId: replayId,
        text: "sync to my other device",
        sentAt,
        replyTo,
      }),
      createdAt: new Date(sentAt).toISOString(),
      seq: "7",
    });

    expect(chatFor(f.controller, bobId)).toMatchObject({
      unreadCount: 0,
      messages: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          clientMsgId,
          seq: "7",
          replayId,
          replayAuthor: aliceId,
          text: "sync to my other device",
          createdAt: new Date(sentAt).toISOString(),
          direction: "out",
          status: "sent",
          replyTo,
        },
      ],
    });
  });

  it("loads reply references from history", async () => {
    const clientMsgId = "88888888888888888888888888888888";
    const replyTo = {
      id: newReplayMessageId(),
      author: "other" as const,
      preview: "history quote",
    };
    const controller = new ChatController(alice, aliceId, session("token"), {
      fetchPeerKeys: async () => userKeys(bob),
      getHistory: async () => ({
        hasMore: false,
        messages: [
          {
            id: "history-reply",
            seq: "1",
            direction: "out" as const,
            clientMsgId,
            payload: encryptHistoryEntry({
              historyKey: alice.historyKey,
              clientMsgId,
              peerId: bobId,
              senderId: aliceId,
              text: "answer from history",
              sentAt: 1_700_000_000_000,
              replyTo,
            }),
            createdAt: new Date(1_700_000_000_000).toISOString(),
            deliveredAt: null,
          },
        ],
      }),
    });

    await controller.openChat(bobId);
    await waitFor(
      () => controller.getSnapshot().chats[0]?.historyLoaded === true,
    );
    expect(controller.getSnapshot().chats[0]!.messages[0]!.replyTo).toEqual(
      replyTo,
    );
    controller.stop();
  });

  it("decrypts reply references from an incoming live message", async () => {
    const replyTo = {
      id: newReplayMessageId(),
      author: "other" as const,
      preview: "incoming quote",
    };
    const ciphertext = encryptTextMessage({
      senderEncryptionPrivateKey: bob.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: bobId,
      recipientId: aliceId,
      text: "incoming answer",
      sentAt: 1_700_000_000_000,
      replyTo,
    });
    const f = makeController();
    await deliverFrame(f.controller, {
      type: "message",
      id: "incoming-reply",
      from: bobId,
      seq: "1",
      ciphertext,
      createdAt: new Date(1_700_000_000_000).toISOString(),
    });
    expect(chatFor(f.controller, bobId)?.messages[0]?.replyTo).toEqual(replyTo);
  });

  it("sends a forward flag to the peer and in the local sender copy", async () => {
    const f = makeController({ initialSession: session("token-forward") });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await f.controller.sendText("forwarded text", undefined, true);

    expect(f.controller.getSnapshot().error).toBe("");
    const message = chatFor(f.controller, bobId)!.messages[0]!;
    expect(message.forwarded).toBe(true);
    expect(message.replyTo).toBeUndefined();
    const frame = f.sockets[0]!.decoded().find((item) => item.type === "send")!;
    expect(
      decryptTextMessage({
        recipientEncryptionPrivateKey: bob.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aliceId,
        recipientId: bobId,
        ciphertext: frame.ciphertext as string,
      }),
    ).toMatchObject({ text: "forwarded text", forwarded: true });
    expect(
      decryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId: frame.clientMsgId as string,
        senderId: aliceId,
        peerId: bobId,
        entry: frame.senderCopy as string,
      }),
    ).toMatchObject({ text: "forwarded text", forwarded: true });
    f.controller.stop();
  });

  it("rejects invalid forwarded values and a forward together with a reply", async () => {
    const f = makeController({ initialSession: session("token-forward-bad") });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    const replyTo = {
      id: newReplayMessageId(),
      author: "other" as const,
      preview: "quoted message",
    };
    for (const value of [false, "true", 1, 0, null, {}, []]) {
      await f.controller.sendText("bad forward", undefined, value as never);
      expect(f.controller.getSnapshot().error).toBe("invalid_text");
    }
    await f.controller.sendText("both", replyTo, true);
    expect(f.controller.getSnapshot().error).toBe("invalid_text");
    expect(chatFor(f.controller, bobId)?.messages).toEqual([]);
    expect(
      f.sockets[0]!.decoded().filter((item) => item.type === "send"),
    ).toEqual([]);
    f.controller.stop();
  });

  it("decrypts the forwarded flag from an incoming live message", async () => {
    const ciphertext = encryptTextMessage({
      senderEncryptionPrivateKey: bob.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: bobId,
      recipientId: aliceId,
      text: "incoming forward",
      sentAt: 1_700_000_000_000,
      forwarded: true,
    });
    const f = makeController();
    await deliverFrame(f.controller, {
      type: "message",
      id: "incoming-forward",
      from: bobId,
      seq: "1",
      ciphertext,
      createdAt: new Date(1_700_000_000_000).toISOString(),
    });
    expect(chatFor(f.controller, bobId)?.messages[0]?.forwarded).toBe(true);
  });

  it("loads the forwarded flag from history and own_message", async () => {
    const clientMsgId = "99999999999999999999999999999999";
    const historyController = new ChatController(
      alice,
      aliceId,
      session("token"),
      {
        fetchPeerKeys: async () => userKeys(bob),
        getHistory: async () => ({
          hasMore: false,
          messages: [
            {
              id: "history-forward",
              seq: "1",
              direction: "out" as const,
              clientMsgId,
              payload: encryptHistoryEntry({
                historyKey: alice.historyKey,
                clientMsgId,
                peerId: bobId,
                senderId: aliceId,
                text: "forward from history",
                sentAt: 1_700_000_000_000,
                forwarded: true,
              }),
              createdAt: new Date(1_700_000_000_000).toISOString(),
              deliveredAt: null,
            },
          ],
        }),
      },
    );
    await historyController.openChat(bobId);
    await waitFor(
      () => historyController.getSnapshot().chats[0]?.historyLoaded === true,
    );
    expect(
      historyController.getSnapshot().chats[0]!.messages[0]!.forwarded,
    ).toBe(true);
    historyController.stop();

    const replayId = newReplayMessageId();
    const sentAt = 1_700_000_000_000;
    const ownController = makeController();
    await deliverFrame(ownController.controller, {
      type: "own_message",
      id: "00000000-0000-4000-8000-000000000009",
      to: bobId,
      clientMsgId,
      senderCopy: encryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId,
        peerId: bobId,
        senderId: aliceId,
        messageId: replayId,
        text: "sync forward",
        sentAt,
        forwarded: true,
      }),
      createdAt: new Date(sentAt).toISOString(),
      seq: "8",
    });
    expect(
      chatFor(ownController.controller, bobId)?.messages[0]?.forwarded,
    ).toBe(true);
  });

  it("merges a repeated own_message by clientMsgId without adding a row", async () => {
    const f = makeController({
      initialSession: session("token-own-duplicate"),
    });
    await f.controller.openChat(bobId);
    await f.controller.sendText("one message");
    const clientMsgId = chatFor(f.controller, bobId)?.messages[0]?.clientMsgId;
    expect(clientMsgId).toBeDefined();
    const senderCopy = encryptHistoryEntry({
      historyKey: alice.historyKey,
      clientMsgId: clientMsgId!,
      peerId: bobId,
      senderId: aliceId,
      text: "one message",
      sentAt: Date.now(),
    });
    await deliverFrame(f.controller, {
      type: "own_message",
      id: "00000000-0000-4000-8000-000000000002",
      to: bobId,
      clientMsgId: clientMsgId!,
      senderCopy,
      createdAt: new Date().toISOString(),
      seq: "8",
    });
    await deliverFrame(f.controller, {
      type: "own_message",
      id: "00000000-0000-4000-8000-000000000002",
      to: bobId,
      clientMsgId: clientMsgId!,
      senderCopy,
      createdAt: new Date().toISOString(),
      seq: "8",
    });

    expect(chatFor(f.controller, bobId)?.messages).toHaveLength(1);
    expect(chatFor(f.controller, bobId)?.messages[0]).toMatchObject({
      id: "00000000-0000-4000-8000-000000000002",
      clientMsgId: clientMsgId!,
      seq: "8",
      status: "sent",
    });
  });

  it("ignores own_message addressed to this same account", async () => {
    const f = makeController();
    await deliverFrame(f.controller, {
      type: "own_message",
      id: "00000000-0000-4000-8000-000000000004",
      to: aliceId,
      clientMsgId: "33333333333333333333333333333333",
      senderCopy: "invalid-but-ignored",
      createdAt: new Date().toISOString(),
      seq: "1",
    });
    expect(f.controller.getSnapshot().chats).toEqual([]);
  });

  it("ignores own_message at or below the cleared sequence", async () => {
    const f = makeController();
    await deliverFrame(f.controller, {
      type: "conversation_cleared",
      peerId: bobId,
      clearedBeforeSeq: "12",
    });
    const clientMsgId = "44444444444444444444444444444444";
    await deliverFrame(f.controller, {
      type: "own_message",
      id: "00000000-0000-4000-8000-000000000005",
      to: bobId,
      clientMsgId,
      senderCopy: encryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId,
        peerId: bobId,
        senderId: aliceId,
        text: "cleared",
        sentAt: Date.now(),
      }),
      createdAt: new Date().toISOString(),
      seq: "12",
    });
    expect(chatFor(f.controller, bobId)).toMatchObject({
      cleared: true,
      messages: [],
    });
  });

  it("silently skips a v2 sender copy encrypted with a different history key", async () => {
    const f = makeController();
    const clientMsgId = "55555555555555555555555555555555";
    await deliverFrame(f.controller, {
      type: "own_message",
      id: "00000000-0000-4000-8000-000000000006",
      to: bobId,
      clientMsgId,
      senderCopy: encryptHistoryEntry({
        historyKey: charlie.historyKey,
        clientMsgId,
        peerId: bobId,
        senderId: aliceId,
        text: "not for this device",
        sentAt: Date.now(),
      }),
      createdAt: new Date().toISOString(),
      seq: "13",
    });
    expect(f.controller.getSnapshot().chats).toEqual([]);
  });

  it("keeps a safe placeholder when a non-v2 sender copy cannot be decrypted", async () => {
    const f = makeController();
    await deliverFrame(f.controller, {
      type: "own_message",
      id: "00000000-0000-4000-8000-000000000007",
      to: bobId,
      clientMsgId: "66666666666666666666666666666666",
      senderCopy: "YQ==",
      createdAt: new Date().toISOString(),
      seq: "14",
    });
    expect(chatFor(f.controller, bobId)?.messages[0]).toMatchObject({
      text: "",
      direction: "out",
      status: "sent",
      decryptFailed: true,
    });
  });

  it("does not duplicate own_message when the same row is loaded from history", async () => {
    const clientMsgId = "77777777777777777777777777777777";
    const senderCopy = encryptHistoryEntry({
      historyKey: alice.historyKey,
      clientMsgId,
      peerId: bobId,
      senderId: aliceId,
      text: "same history row",
      sentAt: Date.now(),
    });
    const historyRow = {
      id: "00000000-0000-4000-8000-000000000008",
      seq: "15",
      direction: "out" as const,
      clientMsgId,
      payload: senderCopy,
      createdAt: new Date().toISOString(),
      deliveredAt: null,
    };
    const f = makeController({
      initialSession: session("token-own-history"),
      getHistory: async () => ({ hasMore: false, messages: [historyRow] }),
    });
    await deliverFrame(f.controller, {
      type: "own_message",
      id: historyRow.id,
      to: bobId,
      clientMsgId,
      senderCopy,
      createdAt: historyRow.createdAt,
      seq: historyRow.seq,
    });
    await f.controller.openChat(bobId);
    await waitFor(() => chatFor(f.controller, bobId)?.historyLoaded === true);
    expect(chatFor(f.controller, bobId)?.messages).toHaveLength(1);
    expect(chatFor(f.controller, bobId)?.messages[0]).toMatchObject({
      id: historyRow.id,
      seq: historyRow.seq,
      text: "same history row",
    });
  });

  it("silently skips legacy non-text sender copies", async () => {
    const f = makeController();
    for (const [index, entry] of Object.values(legacyProtocolRows).entries()) {
      await deliverFrame(f.controller, {
        type: "own_message",
        id: `00000000-0000-4000-8000-${String(index + 10).padStart(12, "0")}`,
        to: bobId,
        clientMsgId: entry.clientMsgId,
        senderCopy: entry.senderCopy,
        createdAt: new Date().toISOString(),
        seq: String(index + 16),
      });
    }
    expect(chatFor(f.controller, bobId)).toBeUndefined();
  });

  it("shows error on timeout and retries the exact frame with the same clientMsgId", async () => {
    const f = makeController({
      initialSession: session("token-a"),
      sendTimeoutMs: 5,
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await f.controller.sendText("retry me");
    const original = f.sockets[0]!.decoded().find(
      (frame) => frame.type === "send",
    )!;
    const clientMsgId = original.clientMsgId as string;
    await waitFor(
      () =>
        f.controller.getSnapshot().chats[0]!.messages[0]!.status === "error",
    );
    f.controller.retryMessage(bobId, clientMsgId);
    const sentFrames = f.sockets[0]!.decoded().filter(
      (frame) => frame.type === "send",
    );
    expect(sentFrames).toHaveLength(2);
    expect(sentFrames[1]).toEqual(original);
    expect(f.controller.getSnapshot().chats[0]!.messages[0]!.status).toBe(
      "sending",
    );
    f.controller.stop();
  });

  it("marks a correlated server error and Retry sends the same clientMsgId and ciphertext", async () => {
    const f = makeController({
      initialSession: session("token-a"),
      sendTimeoutMs: 10_000,
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await f.controller.sendText("server rejected");
    const before = f.sockets[0]!.decoded().find(
      (frame) => frame.type === "send",
    )!;
    f.sockets[0]!.frame({
      type: "error",
      code: "recipient_not_found",
      clientMsgId: before.clientMsgId,
    });
    await waitFor(
      () =>
        f.controller.getSnapshot().chats[0]!.messages[0]!.status === "error",
    );
    expect(f.controller.getSnapshot().chats[0]!.messages[0]!.error).toBe(
      "user_not_found",
    );
    f.controller.retryMessage(bobId, String(before.clientMsgId));
    const after = f.sockets[0]!.decoded()
      .filter((frame) => frame.type === "send")
      .at(-1)!;
    expect(after).toEqual(before);
    f.controller.stop();
  });

  it("marks all outstanding sends failed on an error without clientMsgId", async () => {
    const f = makeController({
      initialSession: session("token-a"),
      sendTimeoutMs: 10_000,
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await f.controller.sendText("first");
    await f.controller.sendText("second");
    f.sockets[0]!.frame({ type: "error", code: "rate_limited" });
    await waitFor(() =>
      f.controller
        .getSnapshot()
        .chats[0]!.messages.every((message) => message.status === "error"),
    );
    f.controller.stop();
  });

  it("renders only the failure placeholder and acks when decryption fails or the peer key is invalid", async () => {
    for (const fetchPeerKeys of [
      async () => {
        throw new ApiError(404, "not_found");
      },
      async () => ({ ...userKeys(bob), keyBindingSignature: "00".repeat(64) }),
      async () => userKeys(bob),
    ]) {
      const f = makeController({
        initialSession: session("token-a"),
        userKeys: fetchPeerKeys,
      });
      f.controller.start();
      await waitFor(() => f.sockets.length === 1);
      await authenticate(f.sockets[0]!);
      f.sockets[0]!.frame({
        type: "message",
        id: crypto.randomUUID(),
        from: bobId,
        ciphertext: "not-valid",
        createdAt: new Date().toISOString(),
      });
      await waitFor(() => f.controller.getSnapshot().chats.length === 1);
      await waitFor(() =>
        f.sockets[0]!.decoded().some((frame) => frame.type === "ack"),
      );
      expect(f.controller.getSnapshot().chats[0]!.messages[0]!.text).toBe("");
      expect(
        f.controller.getSnapshot().chats[0]!.messages[0]!.decryptFailed,
      ).toBe(true);
      expect(JSON.stringify(f.controller.getSnapshot())).not.toContain(
        "not-valid",
      );
      f.controller.stop();
    }
  });

  it("renders the legacy placeholder string as ordinary decrypted message text", async () => {
    const f = makeController({ initialSession: session("token-a") });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    f.sockets[0]!.frame({
      type: "message",
      id: crypto.randomUUID(),
      from: bobId,
      ciphertext: encryptTextMessage({
        senderEncryptionPrivateKey: bob.encryption.privateKey,
        recipientEncryptionPublicKey: alice.encryption.publicKey,
        senderId: bobId,
        recipientId: aliceId,
        text: "__DECRYPT_FAILED__",
        sentAt: Date.now(),
      }),
      createdAt: new Date().toISOString(),
    });
    await waitFor(() => f.controller.getSnapshot().chats.length === 1);
    const message = f.controller.getSnapshot().chats[0]!.messages[0]!;
    expect(message.text).toBe("__DECRYPT_FAILED__");
    expect(message.decryptFailed).toBeUndefined();
    f.controller.stop();
  });

  it("serializes 20 mailbox messages and shares one in-flight peer-key request", async () => {
    let release!: (value: UserKeys) => void;
    let requests = 0;
    const deferred = new Promise<UserKeys>((resolve) => {
      release = resolve;
    });
    const f = makeController({
      initialSession: session("token-a"),
      userKeys: async () => {
        requests++;
        return deferred;
      },
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    const frames = Array.from({ length: 20 }, (_, index) => ({
      type: "message",
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      from: bobId,
      ciphertext: encryptTextMessage({
        senderEncryptionPrivateKey: bob.encryption.privateKey,
        recipientEncryptionPublicKey: alice.encryption.publicKey,
        senderId: bobId,
        recipientId: aliceId,
        text: `mail-${index}`,
        sentAt: 1_700_000_000_000 + index,
      }),
      createdAt: new Date(1_700_000_000_000 + index).toISOString(),
    }));
    for (const frame of frames) f.sockets[0]!.frame(frame);
    await waitFor(() => requests === 1);
    expect(f.controller.getSnapshot().chats).toHaveLength(0);
    release(userKeys(bob));
    await waitFor(
      () => f.controller.getSnapshot().chats[0]?.messages.length === 20,
    );
    expect(
      f.controller
        .getSnapshot()
        .chats[0]!.messages.map((message) => message.text),
    ).toEqual(Array.from({ length: 20 }, (_, index) => `mail-${index}`));
    await waitFor(
      () =>
        f.sockets[0]!.decoded()
          .filter((frame) => frame.type === "ack")
          .reduce(
            (count, frame) => count + (frame.ids as string[]).length,
            0,
          ) === 20,
    );
    expect(
      f.sockets[0]!.decoded()
        .filter((frame) => frame.type === "ack")
        .flatMap((frame) => frame.ids as string[]),
    ).toEqual(frames.map((frame) => frame.id));
    expect(requests).toBe(1);
    f.controller.stop();
  });

  it("keeps the active chat and increments unread count for a different incoming peer", async () => {
    const charlie = deriveKeys(
      "letter advice cage absurd amount doctor acoustic avoid letter advice cage above",
    );
    const charlieId = bytesToHex(charlie.identity.publicKey);
    const f = makeController({
      initialSession: session("token-a"),
      userKeys: async (peerId) =>
        peerId === bobId ? userKeys(bob) : userKeys(charlie),
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    f.sockets[0]!.frame({
      type: "message",
      id: crypto.randomUUID(),
      from: charlieId,
      ciphertext: "bad",
      createdAt: new Date().toISOString(),
    });
    await waitFor(() =>
      f.controller
        .getSnapshot()
        .chats.some((chat) => chat.peerId === charlieId),
    );
    expect(f.controller.getSnapshot().activePeer).toBe(bobId);
    expect(
      f.controller.getSnapshot().chats.find((chat) => chat.peerId === charlieId)
        ?.unreadCount,
    ).toBe(1);
    f.controller.selectChat(charlieId);
    expect(
      f.controller.getSnapshot().chats.find((chat) => chat.peerId === charlieId)
        ?.unreadCount,
    ).toBe(0);
    f.controller.stop();
  });

  it("does not increment unread for a repeated v2 WebSocket ciphertext", async () => {
    const f = makeController({
      initialSession: session("token-a"),
      userKeys: async (peerId) =>
        peerId === charlieId ? userKeys(charlie) : userKeys(bob),
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    const ciphertext = encryptTextMessage({
      senderEncryptionPrivateKey: charlie.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: charlieId,
      recipientId: aliceId,
      text: "once",
    });
    for (const [id, seq] of [
      ["row-4", "4"],
      ["row-9", "9"],
    ]) {
      f.sockets[0]!.frame({
        type: "message",
        id,
        seq,
        from: charlieId,
        ciphertext,
        createdAt: new Date().toISOString(),
      });
    }
    await waitFor(() =>
      f.controller
        .getSnapshot()
        .chats.some((chat) => chat.peerId === charlieId),
    );
    const chat = f.controller
      .getSnapshot()
      .chats.find((item) => item.peerId === charlieId)!;
    expect(chat.messages).toHaveLength(1);
    expect(chat.messages[0]).toMatchObject({ seq: "4", text: "once" });
    expect(chat.unreadCount).toBe(1);
    f.controller.stop();
  });

  it("uses the refreshed token for peer-key requests and logout after a 4401 reconnect", async () => {
    const logoutTokens: string[] = [];
    const f = makeController({
      initialSession: session("old-token"),
      logout: async (token) => {
        logoutTokens.push(token);
      },
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    f.sockets[0]!.close(4401);
    await waitFor(() => f.sockets.length === 2);
    await authenticate(f.sockets[1]!);
    await f.controller.openChat(bobId);
    expect(f.tokens.at(-1)).toBe("token-1");
    await f.controller.logout();
    expect(logoutTokens).toEqual(["token-1"]);
  });

  it("relogs in once and retries a peer-key request after an API 401", async () => {
    const f = makeController({
      initialSession: session("expired-at-server"),
      userKeys: async (peerId, token) => {
        if (token === "expired-at-server")
          throw new ApiError(401, "unauthorized");
        expect(peerId).toBe(bobId);
        return userKeys(bob);
      },
    });
    await f.controller.openChat(bobId);
    expect(f.tokens).toEqual(["expired-at-server", "token-1"]);
    expect(f.controller.currentToken()).toBe("token-1");
    expect(f.controller.getSnapshot().activePeer).toBe(bobId);
    f.controller.stop();
  });

  it("separates missing users, bad peer keys, and unavailable key lookup", async () => {
    for (const [failure, expected] of [
      [new ApiError(404, "not_found"), "user_not_found"],
      [new Error("key_binding_invalid"), "bad_peer_key"],
      [new ApiError(0, "network_timeout"), "server_unavailable"],
    ] as const) {
      const f = makeController({
        initialSession: session("token-a"),
        userKeys: async () => {
          throw failure;
        },
      });
      await f.controller.openChat(bobId);
      expect(f.controller.getSnapshot().error).toBe(expected);
      expect(f.controller.getSnapshot().activePeer).toBe("");
      f.controller.stop();
    }
  });

  it("prefetches a selected peer key and queues a message while the socket is closed", async () => {
    let rejectLaterFetch = false;
    let resolveFetch!: (value: UserKeys) => void;
    const fetchPeerKeys = vi.fn(async () => {
      if (rejectLaterFetch) throw new TypeError("offline");
      return new Promise<UserKeys>((resolve) => {
        resolveFetch = resolve;
      });
    });
    const outbox = makeOutbox();
    const controller = new ChatController(alice, aliceId, session("token"), {
      fetchPeerKeys,
      outbox: outbox.store,
    });
    (controller as unknown as { profileShared: Set<string> }).profileShared.add(
      bobId,
    );
    (controller as unknown as { update: (patch: object) => void }).update({
      chats: [
        { peerId: bobId, messages: [], unreadCount: 0, historyLoaded: true },
      ],
    });
    controller.selectChat(bobId);
    await waitFor(() => fetchPeerKeys.mock.calls.length === 1);
    await waitFor(() => controller.getSnapshot().activePeer === bobId);
    resolveFetch(userKeys(bob));
    rejectLaterFetch = true;
    await controller.sendText("queued offline");
    expect(controller.getSnapshot().error).toBe("");
    expect(chatFor(controller, bobId)?.messages[0]?.status).toBe("sending");
    expect(outbox.queued).toHaveLength(1);
    expect(fetchPeerKeys).toHaveBeenCalledTimes(1);
    controller.stop();
  });

  it("does not show a failed selected peer-key prefetch as a chat error", async () => {
    let requestFailed = false;
    const controller = new ChatController(alice, aliceId, session("token"), {
      fetchPeerKeys: async () => {
        requestFailed = true;
        throw new TypeError("offline");
      },
    });
    (controller as unknown as { profileShared: Set<string> }).profileShared.add(
      bobId,
    );
    (controller as unknown as { update: (patch: object) => void }).update({
      chats: [
        { peerId: bobId, messages: [], unreadCount: 0, historyLoaded: true },
      ],
    });
    controller.selectChat(bobId);
    await waitFor(() => controller.getSnapshot().activePeer === bobId);
    await waitFor(() => requestFailed);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.getSnapshot().error).toBe("");
    controller.stop();
  });

  it("blocks opening a missing peer from the new-chat form", async () => {
    const f = makeController({
      initialSession: session("token"),
      userKeys: async () => {
        throw new ApiError(404, "not_found");
      },
    });
    await f.controller.openChat(bobId);
    expect(f.controller.getSnapshot().error).toBe("user_not_found");
    expect(f.controller.getSnapshot().activePeer).toBe("");
    expect(chatFor(f.controller, bobId)).toBeUndefined();
    f.controller.stop();
  });

  it("blocks opening a peer with an invalid key", async () => {
    const f = makeController({
      initialSession: session("token"),
      userKeys: async () => {
        throw new Error("key_binding_invalid");
      },
    });
    await f.controller.openChat(bobId);
    expect(f.controller.getSnapshot().error).toBe("bad_peer_key");
    expect(f.controller.getSnapshot().activePeer).toBe("");
    f.controller.stop();
  });

  it("blocks a new chat when the peer-key lookup is offline", async () => {
    const f = makeController({
      initialSession: session("token"),
      userKeys: async () => {
        throw new TypeError("offline");
      },
    });
    await f.controller.openChat(bobId);
    expect(f.controller.getSnapshot().error).toBe("server_unavailable");
    expect(f.controller.getSnapshot().activePeer).toBe("");
    expect(chatFor(f.controller, bobId)).toBeUndefined();
    f.controller.stop();
  });

  it("opens an existing chat when the peer-key lookup is offline", async () => {
    const controller = new ChatController(alice, aliceId, session("token"), {
      fetchPeerKeys: async () => {
        throw new TypeError("offline");
      },
    });
    (controller as unknown as { update: (patch: object) => void }).update({
      chats: [
        { peerId: bobId, messages: [], unreadCount: 0, historyLoaded: true },
      ],
    });
    (controller as unknown as { profileShared: Set<string> }).profileShared.add(
      bobId,
    );
    await controller.openChat(bobId);
    expect(controller.getSnapshot().activePeer).toBe(bobId);
    expect(controller.getSnapshot().error).toBe("");
    controller.stop();
  });

  it("does not prefetch a key for the saved chat", async () => {
    const fetchPeerKeys = vi.fn(async () => userKeys(bob));
    const controller = new ChatController(alice, aliceId, session("token"), {
      fetchPeerKeys,
    });
    await controller.openChat(aliceId);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchPeerKeys).not.toHaveBeenCalled();
    controller.stop();
  });

  it("reports a synchronous socket send failure as unavailable and marks the message failed", async () => {
    const f = makeController({ initialSession: session("token-a") });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    f.sockets[0]!.failSend = true;
    await f.controller.sendText("fails on the socket");
    const state = f.controller.getSnapshot();
    expect(state.error).toBe("server_unavailable");
    expect(state.chats[0]!.messages[0]!.status).toBe("error");
    expect(state.chats[0]!.messages[0]!.error).toBe("send_failed");
    f.controller.stop();
  });

  it("retries logout once with a fresh token after a 401", async () => {
    const logoutTokens: string[] = [];
    const controller = new ChatController(alice, aliceId, session("expired"), {
      login: async () => session("fresh"),
      logout: async (token) => {
        logoutTokens.push(token);
        if (token === "expired") throw new ApiError(401, "unauthorized");
      },
    });
    await controller.logout();
    expect(logoutTokens).toEqual(["expired", "fresh"]);
  });

  it("merges history and live frames by id or clientMsgId without duplicates", () => {
    const base: ChatMessage = {
      id: "client",
      clientMsgId: "same",
      text: "pending",
      createdAt: "2025-01-01T00:00:00.000Z",
      direction: "out",
      status: "sending",
      arrivalOrder: 0,
    };
    const history: ChatMessage = {
      ...base,
      id: "server-id",
      text: "saved",
      seq: "4",
      status: undefined,
      arrivalOrder: 1,
    };
    const result = mergeMessages([base], [history]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: "server-id",
      clientMsgId: "same",
      text: "saved",
      status: "sending",
    });
  });

  it("deduplicates v2 replay IDs and keeps the smaller server sequence", () => {
    const first: ChatMessage = {
      id: "row-8",
      replayId: "AQEBAQEBAQEBAQEBAQEBAQ==",
      replayAuthor: charlieId,
      seq: "8",
      text: "once",
      createdAt: "2025-01-01T00:00:08Z",
      direction: "in",
      arrivalOrder: 0,
    };
    const duplicate: ChatMessage = {
      ...first,
      id: "row-12",
      seq: "12",
      text: "duplicate",
      arrivalOrder: 1,
    };
    const merged = mergeMessages([first], [duplicate]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: "row-8", seq: "8", text: "once" });
  });

  it("compensates unread once when a live message arrives in history", () => {
    const live: ChatMessage = {
      id: "live-row",
      replayId: "live-id",
      replayAuthor: bobId,
      countedUnread: true,
      seq: "8",
      text: "hello",
      createdAt: "2025-01-01T00:00:08Z",
      direction: "in",
      arrivalOrder: 0,
    };
    const history = {
      ...live,
      id: "history-row",
      seq: "4",
      countedUnread: undefined,
    };
    const chat = { peerId: bobId, messages: [live], unreadCount: 1 };
    const first = unreadAfterHistoryMerge(chat, [history]);
    expect(first.unreadCount).toBe(0);
    expect(mergeMessages(first.messages, [history])).toHaveLength(1);
    const second = unreadAfterHistoryMerge(
      {
        ...chat,
        unreadCount: first.unreadCount,
        messages: mergeMessages(first.messages, [history]),
      },
      [history],
    );
    expect(second.unreadCount).toBe(0);
    expect(mergeMessages(second.messages, [history])).toHaveLength(1);
  });

  it("keeps unread when the same history row has the same id", () => {
    const live: ChatMessage = {
      id: "same-row",
      replayId: "same-replay",
      replayAuthor: bobId,
      countedUnread: true,
      text: "hello",
      createdAt: "2025-01-01T00:00:00Z",
      direction: "in",
      arrivalOrder: 0,
    };
    const result = unreadAfterHistoryMerge(
      { peerId: bobId, messages: [live], unreadCount: 1 },
      [{ ...live, countedUnread: undefined }],
    );
    expect(result.unreadCount).toBe(1);
    expect(result.messages[0]?.countedUnread).toBe(true);
  });

  it("does not compensate unread for messages loaded from history earlier", () => {
    const live: ChatMessage[] = ["one", "two"].map((id, index) => ({
      id,
      replayId: id,
      replayAuthor: bobId,
      countedUnread: true,
      text: id,
      createdAt: "2025-01-01T00:00:00Z",
      direction: "in",
      arrivalOrder: index,
    }));
    const older: ChatMessage[] = ["old-one", "old-two"].map((id, index) => ({
      id,
      replayId: id,
      replayAuthor: bobId,
      text: id,
      createdAt: "2024-12-31T00:00:00Z",
      direction: "in",
      arrivalOrder: index,
    }));
    const result = unreadAfterHistoryMerge(
      { peerId: bobId, messages: live, unreadCount: 2 },
      older,
    );
    expect(result.unreadCount).toBe(2);
    expect(result.messages.every((message) => message.countedUnread)).toBe(
      true,
    );
  });

  it("does not change unread when the same history page is loaded twice", () => {
    const live: ChatMessage = {
      id: "live-row",
      replayId: "live-id",
      replayAuthor: bobId,
      countedUnread: true,
      text: "hello",
      createdAt: "2025-01-01T00:00:00Z",
      direction: "in",
      arrivalOrder: 0,
    };
    const history = { ...live, id: "history-row", countedUnread: undefined };
    const initial = { peerId: bobId, messages: [live], unreadCount: 1 };
    const first = unreadAfterHistoryMerge(initial, [history]);
    const once = { ...initial, ...first };
    const second = unreadAfterHistoryMerge(once, [history]);
    expect(first.unreadCount).toBe(0);
    expect(second.unreadCount).toBe(0);
  });

  it("does not deduplicate legacy messages by equal text", () => {
    const first: ChatMessage = {
      id: "legacy-1",
      text: "same",
      createdAt: "2025-01-01T00:00:00Z",
      direction: "in",
      arrivalOrder: 0,
    };
    const second: ChatMessage = {
      ...first,
      id: "legacy-2",
      arrivalOrder: 1,
    };
    expect(mergeMessages([first], [second])).toHaveLength(2);
  });

  it("does not merge v2 messages with the same ID from different authors", () => {
    const sent: ChatMessage = {
      id: "sent-row",
      replayId: "AQEBAQEBAQEBAQEBAQEBAQ==",
      replayAuthor: aliceId,
      text: "sent by me",
      createdAt: "2025-01-01T00:00:00Z",
      direction: "out",
      arrivalOrder: 0,
    };
    const received: ChatMessage = {
      ...sent,
      id: "received-row",
      replayAuthor: bobId,
      text: "sent by peer",
      direction: "in",
      arrivalOrder: 1,
    };
    expect(mergeMessages([sent], [received])).toHaveLength(2);
  });

  it("orders merged history and advances its cursor numerically across digit boundaries", async () => {
    const calls: Array<string | undefined> = [];
    const createEntry = (seq: string) => {
      const clientMsgId = seq.padStart(32, "0");
      return {
        id: `history-${seq}`,
        seq,
        direction: "out" as const,
        clientMsgId,
        payload: encryptHistoryEntry({
          historyKey: alice.historyKey,
          senderId: aliceId,
          clientMsgId,
          peerId: bobId,
          text: `message ${seq}`,
          sentAt: Date.now(),
        }),
        createdAt: `2025-01-01T00:00:${seq.padStart(2, "0")}Z`,
        deliveredAt: null,
      };
    };
    const controller = new ChatController(alice, aliceId, session("token"), {
      fetchPeerKeys: async () => userKeys(bob),
      getHistory: async (_peerId, _token, before) => {
        calls.push(before);
        return before === undefined
          ? {
              hasMore: true,
              messages: ["231", "99", "101", "100"].map(createEntry),
            }
          : { hasMore: false, messages: ["98"].map(createEntry) };
      },
    });

    await controller.openChat(bobId);
    await waitFor(
      () => controller.getSnapshot().chats[0]?.messages.length === 4,
    );
    expect(
      controller.getSnapshot().chats[0]!.messages.map((message) => message.seq),
    ).toEqual(["99", "100", "101", "231"]);

    await controller.loadHistory(bobId);
    await waitFor(() => controller.getSnapshot().chats[0]?.hasMore === false);
    expect(calls).toEqual([undefined, "99"]);
    expect(
      controller.getSnapshot().chats[0]!.messages.map((message) => message.seq),
    ).toEqual(["98", "99", "100", "101", "231"]);
    controller.stop();
  });

  it("does not request history again when selecting an already loaded chat", async () => {
    const requests: Array<string | undefined> = [];
    const controller = new ChatController(alice, aliceId, session("token"), {
      fetchPeerKeys: async () => userKeys(bob),
      getHistory: async (_peerId, _token, before) => {
        requests.push(before);
        return { hasMore: true, messages: [] };
      },
    });
    await controller.openChat(bobId);
    await waitFor(
      () => controller.getSnapshot().chats[0]?.historyLoaded === true,
    );
    controller.selectChat(bobId);
    await Promise.resolve();
    expect(requests).toEqual([undefined]);
    controller.stop();
  });

  it("catches up changed loaded chats after reconnect and skips unchanged inactive chats", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const historyRequests: Array<{ peerId: string; before?: string }> = [];
    const catchupRequests: Array<{ peerId: string; after: string }> = [];
    let conversationCalls = 0;
    const entry = (peerId: string, seq: string, direction: "in" | "out") => {
      const clientMsgId = seq.padStart(32, "0");
      return {
        clientMsgId,
        id: `history-${peerId}-${seq}`,
        seq,
        direction,
        payload:
          direction === "out"
            ? encryptHistoryEntry({
                historyKey: alice.historyKey,
                senderId: aliceId,
                clientMsgId,
                peerId,
                text: `message ${seq}`,
                sentAt: Date.now(),
              })
            : "YQ==",
        createdAt: new Date().toISOString(),
        deliveredAt: null,
      };
    };
    const f = makeController({
      initialSession: session("token-a"),
      getConversations: async () => {
        conversationCalls++;
        return {
          conversations:
            conversationCalls === 1
              ? []
              : [
                  { peerId: bobId, lastSeq: "100", lastCreatedAt: future() },
                  { peerId: charlieId, lastSeq: "99", lastCreatedAt: future() },
                ],
        };
      },
      getHistory: async (peerId, _token, before) => {
        historyRequests.push({ peerId, before });
        return {
          hasMore: true,
          messages: [entry(peerId, "99", peerId === bobId ? "in" : "out")],
        };
      },
      getHistoryAfter: async (peerId, _token, after) => {
        catchupRequests.push({ peerId, after });
        return {
          hasMore: false,
          messages: [entry(peerId, "100", peerId === bobId ? "in" : "out")],
        };
      },
      random: () => 0,
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await f.controller.openChat(bobId);
    await f.controller.loadHistory(bobId);
    f.controller.closeActiveChat();
    await f.controller.openChat(charlieId);
    await f.controller.loadHistory(charlieId);
    f.controller.closeActiveChat();
    f.sockets[0]!.close(1006);
    await vi.advanceTimersByTimeAsync(800);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.sockets).toHaveLength(2);
    f.sockets[1]!.open();
    f.sockets[1]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.controller.getSnapshot().connectionState).toBe("connected");
    expect(
      f.controller.getSnapshot().chats.find((chat) => chat.peerId === bobId)
        ?.historyStale,
    ).toBe(true);
    expect(
      f.controller.getSnapshot().chats.find((chat) => chat.peerId === charlieId)
        ?.historyStale,
    ).toBe(false);
    expect(
      (f.controller as unknown as { hasConnected: boolean }).hasConnected,
    ).toBe(true);
    f.controller.selectChat(charlieId);
    expect(catchupRequests).toEqual([]);
    f.controller.selectChat(bobId);
    await vi.waitFor(() => expect(catchupRequests).toHaveLength(1));
    expect(historyRequests).toEqual([
      { peerId: bobId, before: undefined },
      { peerId: charlieId, before: undefined },
    ]);
    expect(catchupRequests).toEqual([{ peerId: bobId, after: "99" }]);
    expect(
      f.controller
        .getSnapshot()
        .chats.find((chat) => chat.peerId === bobId)
        ?.messages.map((message) => message.seq)
        .filter((seq): seq is string => !!seq),
    ).toEqual(["99", "100"]);
    expect(
      f.controller
        .getSnapshot()
        .chats.find((chat) => chat.peerId === charlieId)
        ?.messages.map((message) => message.seq)
        .filter((seq): seq is string => !!seq),
    ).toEqual(["99"]);
    f.controller.stop();
  });

  it("retries conversation heads independently and reloads the active chat after recovery", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    let conversationCalls = 0;
    let historyCalls = 0;
    const f = makeController({
      initialSession: session("token-a"),
      getConversations: async () => {
        conversationCalls++;
        if (conversationCalls === 1)
          throw new ApiError(401, "invalid_credentials");
        if (conversationCalls < 3) throw new TypeError("server starting");
        return {
          conversations: [
            { peerId: bobId, lastSeq: "1", lastCreatedAt: future() },
          ],
        };
      },
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => {
        historyCalls++;
        if (historyCalls === 1) throw new TypeError("server starting");
        return { messages: [], hasMore: false };
      },
    });

    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.controller.getSnapshot().connectionState).toBe("connected");
    await f.controller.openChat(bobId);
    await vi.advanceTimersByTimeAsync(0);
    expect(historyCalls).toBe(1);

    expect(conversationCalls).toBe(3);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(conversationCalls).toBe(3);
    await f.controller.loadHistory(bobId);
    await vi.waitFor(() => expect(historyCalls).toBe(2));
    expect(conversationCalls).toBe(3);
    expect(f.controller.getSnapshot().connectionState).toBe("connected");
    expect(f.controller.getSnapshot().chats[0]?.historyLoaded).toBe(true);
    f.controller.stop();
  });

  it("reloads an active chat whose history request failed before reconnect", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    let historyCalls = 0;
    let conversationCalls = 0;
    const f = makeController({
      initialSession: session("token-a"),
      getConversations: async () => {
        conversationCalls++;
        return {
          conversations:
            conversationCalls === 1
              ? []
              : [{ peerId: bobId, lastSeq: "5", lastCreatedAt: future() }],
        };
      },
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => {
        historyCalls++;
        if (historyCalls === 1) throw new TypeError("server restarting");
        return { messages: [], hasMore: false };
      },
      random: () => 0,
    });

    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await f.controller.openChat(bobId);
    await vi.advanceTimersByTimeAsync(0);
    expect(historyCalls).toBe(1);
    expect(f.controller.getSnapshot().chats[0]?.historyLoaded).not.toBe(true);

    f.sockets[0]!.close(1006);
    await vi.advanceTimersByTimeAsync(800);
    expect(f.sockets).toHaveLength(2);
    f.sockets[1]!.open();
    f.sockets[1]!.frame({ type: "auth_ok" });
    await vi.waitFor(() => expect(historyCalls).toBe(2));
    expect(f.controller.getSnapshot().connectionState).toBe("connected");
    expect(f.controller.getSnapshot().chats[0]?.historyLoaded).toBe(true);
    f.controller.stop();
  });

  it("keeps successful history when acknowledged outbox cleanup fails", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const clientMsgId = "00000000000000000000000000000003";
      const controller = new ChatController(alice, aliceId, session("token"), {
        fetchPeerKeys: async () => userKeys(bob),
        outbox: {
          list: async () => [],
          put: async () => undefined,
          remove: async () => {
            throw new Error("indexeddb unavailable");
          },
          clear: async () => undefined,
        },
        getHistory: async () => ({
          hasMore: false,
          messages: [
            {
              id: "outbox-cleanup",
              seq: "7",
              direction: "out",
              clientMsgId,
              payload: encryptHistoryEntry({
                historyKey: alice.historyKey,
                senderId: aliceId,
                clientMsgId,
                peerId: bobId,
                text: "saved message",
                sentAt: Date.now(),
              }),
              createdAt: new Date().toISOString(),
              deliveredAt: null,
            },
          ],
        }),
      });
      await controller.openChat(bobId);
      await waitFor(
        () => controller.getSnapshot().chats[0]?.historyLoaded === true,
      );
      expect(controller.getSnapshot().error).toBe("");
      expect(controller.getSnapshot().chats[0]?.messages[0]?.text).toBe(
        "saved message",
      );
      expect(warning).toHaveBeenCalledWith(
        "Could not remove acknowledged outbox item",
      );
      controller.stop();
    } finally {
      warning.mockRestore();
    }
  });

  it("clears presence statuses when the server connection is lost", async () => {
    vi.useFakeTimers();
    const f = makeController({ initialSession: session("token") });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.frame({
      type: "presence",
      presences: [{ peerId: bobId, online: true, lastSeenAt: null }],
    });
    await vi.waitFor(() =>
      expect(f.controller.getSnapshot().presence[bobId]?.online).toBe(true),
    );
    f.sockets[0]!.close(1006);
    expect(f.controller.getSnapshot().presence).toEqual({});
    f.controller.stop();
  });

  it("uses the final ten ID characters when a contact name is missing", () => {
    expect(contactLabel(bobId, {})).toBe(bobId.slice(-10));
    expect(contactLabel(bobId, { [bobId]: "Bob" })).toBe("Bob");
  });

  it("keeps conversations visible when contacts fail and uses ID labels", async () => {
    vi.stubGlobal("window", {});
    const controller = new ChatController(alice, aliceId, session("token"), {
      getConversations: async () => ({
        conversations: [
          { peerId: bobId, lastSeq: "2", lastCreatedAt: future() },
        ],
      }),
      getContacts: async () => {
        throw new ApiError(500, "internal_error");
      },
    });
    await (
      controller as unknown as { loadAccountData(): Promise<void> }
    ).loadAccountData();
    expect(controller.getSnapshot().chats.map((chat) => chat.peerId)).toEqual([
      bobId,
    ]);
    expect(controller.getSnapshot().contactsError).toBe(false);
    expect(contactLabel(bobId, controller.getSnapshot().contacts)).toBe(
      bobId.slice(-10),
    );
    controller.stop();
  });

  it("shows waking before the deadline without a contacts error", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => {
        throw new ApiError(500, "internal_error");
      },
    });
    await (
      controller as unknown as { loadContacts(token: string): Promise<void> }
    ).loadContacts("token");
    expect(controller.getSnapshot().contactsError).toBe(false);
    (
      controller as unknown as {
        scheduleAccountRetry(resource: "contacts"): void;
      }
    ).scheduleAccountRetry("contacts");
    expect(controller.getSnapshot().waking).toBe(true);
    await vi.advanceTimersByTimeAsync(89_999);
    expect(controller.getSnapshot().waking).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(controller.getSnapshot().waking).toBe(false);
    expect(controller.getSnapshot().contactsError).toBe(false);
    controller.stop();
  });

  it("keeps waking expired after the next account retry", async () => {
    vi.useFakeTimers();
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => {
        throw new ApiError(500, "internal_error");
      },
    });
    const internals = controller as unknown as {
      scheduleAccountRetry(resource: "contacts"): void;
      resetAccountRetry(resource: "contacts"): void;
      loadContacts(token: string): Promise<void>;
    };
    await internals.loadContacts("token");
    expect(controller.getSnapshot().contactsError).toBe(false);
    internals.resetAccountRetry("contacts");
    vi.advanceTimersByTime(90_000);
    expect(controller.getSnapshot().waking).toBe(false);

    internals.scheduleAccountRetry("contacts");

    expect(controller.getSnapshot().waking).toBe(false);
    expect(controller.getSnapshot().contactsError).toBe(false);
    controller.stop();
  });

  it("ends waking immediately after an account endpoint responds", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => ({ version: "0", blob: null }),
    });
    (
      controller as unknown as {
        scheduleAccountRetry(resource: "contacts"): void;
      }
    ).scheduleAccountRetry("contacts");
    expect(controller.getSnapshot().waking).toBe(true);
    await (
      controller as unknown as { loadContacts(token: string): Promise<void> }
    ).loadContacts("token");
    expect(controller.getSnapshot().waking).toBe(false);
    controller.stop();
  });

  it("hides the contacts error until two failures after the first server response", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => {
        throw new ApiError(500, "internal_error");
      },
    });
    const internals = controller as unknown as {
      markServerResponded(): void;
      loadContacts(token: string): Promise<void>;
    };
    internals.markServerResponded();
    await internals.loadContacts("token");
    expect(controller.getSnapshot().contactsError).toBe(false);
    await internals.loadContacts("token");
    expect(controller.getSnapshot().contactsError).toBe(true);
    controller.stop();
  });

  it("cancels pending account retries and reloads immediately on first server response", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    let calls = 0;
    const clearTimer = vi.fn(globalThis.clearTimeout);
    const controller = new ChatController(alice, aliceId, session("token"), {
      clearTimer,
      getConversations: async () => ({ conversations: [] }),
      getContacts: async () => {
        calls++;
        if (calls === 1) throw new ApiError(500, "internal_error");
        return { version: "0", blob: null };
      },
    });
    const internals = controller as unknown as {
      accountDataRetryTimers: Map<string, ReturnType<typeof setTimeout>>;
      scheduleAccountRetry(resource: "contacts"): void;
    };
    internals.scheduleAccountRetry("contacts");
    expect(internals.accountDataRetryTimers.has("contacts")).toBe(true);
    await (
      controller as unknown as { loadAccountData(): Promise<void> }
    ).loadAccountData();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(calls).toBe(2));
    expect(internals.accountDataRetryTimers.size).toBe(0);
    expect(clearTimer).toHaveBeenCalled();
    controller.stop();
  });

  it("does not show waking after the server has responded once", () => {
    vi.useFakeTimers();
    const controller = new ChatController(alice, aliceId, session("token"));
    const internals = controller as unknown as {
      markServerResponded(): void;
      scheduleAccountRetry(resource: "contacts"): void;
    };
    internals.markServerResponded();
    internals.scheduleAccountRetry("contacts");
    expect(controller.getSnapshot().waking).toBe(false);
    controller.stop();
  });

  it("clears the waking timeout on stop", () => {
    vi.useFakeTimers();
    const clearTimer = vi.fn(globalThis.clearTimeout);
    const controller = new ChatController(alice, aliceId, session("token"), {
      clearTimer,
    });
    (
      controller as unknown as {
        scheduleAccountRetry(resource: "contacts"): void;
      }
    ).scheduleAccountRetry("contacts");
    const count = vi.getTimerCount();
    expect(count).toBeGreaterThan(0);
    controller.stop();
    expect(clearTimer).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("applies server clears, filters old history and live frames, and removes only that peer's outbox items", async () => {
    vi.stubGlobal("window", {});
    const queued = [bobId, charlieId].map((peerId, index) => {
      const clientMsgId = (index + 20).toString(16).padStart(32, "0");
      return {
        type: "send" as const,
        clientMsgId,
        to: peerId,
        ciphertext: "Y2lwaGVy",
        senderCopy: encryptHistoryEntry({
          historyKey: alice.historyKey,
          senderId: aliceId,
          clientMsgId,
          peerId,
          text: `queued ${index}`,
          sentAt: Date.now(),
        }),
      };
    });
    const outbox = {
      list: async () => queued.slice(),
      put: async () => undefined,
      remove: async (_userId: string, id: string) => {
        const index = queued.findIndex((frame) => frame.clientMsgId === id);
        if (index >= 0) queued.splice(index, 1);
      },
      removeForPeer: async (_userId: string, peerId: string) => {
        for (let index = queued.length - 1; index >= 0; index--)
          if (queued[index]?.to === peerId) queued.splice(index, 1);
      },
      clear: async () => undefined,
    };
    const historyEntry = (seq: string) => {
      const clientMsgId = seq.padStart(32, "0");
      return {
        id: `history-${seq}`,
        seq,
        direction: "out" as const,
        clientMsgId,
        payload: encryptHistoryEntry({
          historyKey: alice.historyKey,
          senderId: aliceId,
          clientMsgId,
          peerId: bobId,
          text: `history ${seq}`,
          sentAt: Date.now(),
        }),
        createdAt: new Date().toISOString(),
        deliveredAt: null,
      };
    };
    const f = makeController({
      initialSession: session("token-clear"),
      deferOutgoingUntilConversations: true,
      outbox,
      getConversations: async () => ({
        conversations: [
          { peerId: bobId, lastSeq: "100", lastCreatedAt: future() },
        ],
        cleared: [{ peerId: bobId, clearedBeforeSeq: "99" }],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({
        hasMore: false,
        messages: [historyEntry("98"), historyEntry("100")],
      }),
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok", userId: aliceId });
    await waitFor(() => chatFor(f.controller, bobId) !== undefined);
    await f.controller.openChat(bobId);
    await waitFor(() => chatFor(f.controller, bobId)?.historyLoaded === true);
    expect(
      chatFor(f.controller, bobId)
        ?.messages.map((message) => message.seq)
        .filter((seq) => !!seq),
    ).toEqual(["100"]);
    expect(queued.map((frame) => frame.to)).toEqual([bobId, charlieId]);

    f.sockets[0]!.frame({
      type: "conversation_cleared",
      peerId: bobId,
      clearedBeforeSeq: "100",
    });
    await waitFor(() => chatFor(f.controller, bobId)?.cleared === true);
    await waitFor(() => queued.length === 1);
    expect(queued.map((frame) => frame.to)).toEqual([charlieId]);
    const oldCiphertext = encryptTextMessage({
      senderEncryptionPrivateKey: bob.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: bobId,
      recipientId: aliceId,
      text: "old",
      sentAt: Date.now(),
    });
    const handleFrame = (
      f.controller as unknown as {
        handleFrame(frame: IncomingFrame): Promise<void>;
      }
    ).handleFrame.bind(f.controller);
    await handleFrame({
      type: "message",
      id: "cleared-live",
      from: bobId,
      seq: "100",
      ciphertext: oldCiphertext,
      createdAt: new Date().toISOString(),
    });
    expect(chatFor(f.controller, bobId)).toMatchObject({
      cleared: true,
      messages: [],
    });
    const newCiphertext = encryptTextMessage({
      senderEncryptionPrivateKey: bob.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: bobId,
      recipientId: aliceId,
      text: "new after clear",
      sentAt: Date.now(),
    });
    await handleFrame({
      type: "message",
      id: "new-live",
      from: bobId,
      seq: "101",
      ciphertext: newCiphertext,
      createdAt: new Date().toISOString(),
    });
    expect(
      f.controller.getSnapshot().chats.find((chat) => chat.peerId === bobId)
        ?.messages[0]?.text,
    ).toBe("new after clear");
    f.controller.stop();
  });

  it("clearChat keeps the active chat cleared and timestamps the empty entry", async () => {
    const now = Date.parse("2026-11-17T10:00:00.000Z");
    const f = makeController({
      initialSession: session("token-clear-action"),
      deleteConversation: async () => ({ clearedBeforeSeq: "10" }),
      getHistory: async () => ({ hasMore: false, messages: [] }),
      now: () => now,
      outbox: {
        list: async () => [],
        put: async () => undefined,
        remove: async () => undefined,
        clear: async () => undefined,
      },
    });
    await f.controller.openChat(bobId);
    expect(await f.controller.clearChat(bobId)).toBe(true);
    expect(f.controller.getSnapshot().activePeer).toBe(bobId);
    expect(chatFor(f.controller, bobId)).toMatchObject({
      cleared: true,
      messages: [],
      unreadCount: 0,
      lastCreatedAt: new Date(now).toISOString(),
    });
    f.controller.stop();
  });

  it("deleteChat removes a conversation and closes it when active", async () => {
    const f = makeController({
      initialSession: session("token-delete-action"),
      eraseConversation: async () => ({
        erased: 1,
        clearedBeforeSeq: "10",
      }),
      getHistory: async () => ({ hasMore: false, messages: [] }),
      outbox: {
        list: async () => [],
        put: async () => undefined,
        remove: async () => undefined,
        clear: async () => undefined,
      },
    });
    await f.controller.openChat(bobId);
    expect(await f.controller.deleteChat(bobId)).toBe(true);
    expect(chatFor(f.controller, bobId)).toBeUndefined();
    expect(f.controller.getSnapshot().activePeer).toBe("");
    f.controller.stop();
  });

  it("keeps Saved messages after both clearChat and deleteChat", async () => {
    const f = makeController({
      initialSession: session("token-saved-clear"),
      deleteConversation: async () => ({ clearedBeforeSeq: "1" }),
      eraseConversation: async () => ({
        erased: 1,
        clearedBeforeSeq: "1",
      }),
      getHistory: async () => ({ hasMore: false, messages: [] }),
      outbox: {
        list: async () => [],
        put: async () => undefined,
        remove: async () => undefined,
        clear: async () => undefined,
      },
    });
    await f.controller.openChat(aliceId);
    expect(await f.controller.clearChat(aliceId)).toBe(true);
    expect(chatFor(f.controller, aliceId)).toMatchObject({
      cleared: true,
      messages: [],
    });
    expect(f.controller.getSnapshot().activePeer).toBe(aliceId);
    expect(await f.controller.deleteChat(aliceId)).toBe(true);
    expect(chatFor(f.controller, aliceId)).toMatchObject({
      cleared: true,
      messages: [],
    });
    expect(f.controller.getSnapshot().activePeer).toBe(aliceId);
    f.controller.stop();
  });

  it("treats conversation_cleared without hidden as visible and removes hidden chats", async () => {
    const f = makeController({
      initialSession: session("token-ws-hidden"),
      getHistory: async () => ({ hasMore: false, messages: [] }),
      outbox: {
        list: async () => [],
        put: async () => undefined,
        remove: async () => undefined,
        clear: async () => undefined,
      },
    });
    const internals = f.controller as unknown as {
      serverConversationPeers: Set<string>;
      knownChangeSeqs: Map<string, string>;
      serverChangeSeqs: Map<string, string>;
      sentReadMarkers: Map<string, string>;
      peerReadMarkers: Map<string, string>;
    };
    await deliverFrame(f.controller, {
      type: "conversation_cleared",
      peerId: bobId,
      clearedBeforeSeq: "5",
      hidden: false,
    });
    internals.serverConversationPeers.add(bobId);
    internals.knownChangeSeqs.set(bobId, "3");
    internals.serverChangeSeqs.set(bobId, "4");
    internals.sentReadMarkers.set(bobId, "5");
    internals.peerReadMarkers.set(bobId, "6");
    expect(chatFor(f.controller, bobId)).toMatchObject({
      cleared: true,
      messages: [],
    });
    f.controller.selectChat(bobId);
    await deliverFrame(f.controller, {
      type: "conversation_cleared",
      peerId: bobId,
      clearedBeforeSeq: "6",
      hidden: true,
    });
    expect(chatFor(f.controller, bobId)).toBeUndefined();
    expect(f.controller.getSnapshot().activePeer).toBe("");
    expect(internals.serverConversationPeers.has(bobId)).toBe(false);
    expect(internals.knownChangeSeqs.has(bobId)).toBe(false);
    expect(internals.serverChangeSeqs.has(bobId)).toBe(false);
    expect(internals.sentReadMarkers.has(bobId)).toBe(false);
    expect(internals.peerReadMarkers.has(bobId)).toBe(false);
    await deliverFrame(f.controller, {
      type: "conversation_cleared",
      peerId: bobId,
      clearedBeforeSeq: "7",
    });
    expect(chatFor(f.controller, bobId)).toMatchObject({
      cleared: true,
      messages: [],
    });
    f.controller.stop();
  });

  it("loads cleared summaries but does not create chats from hidden clear records", async () => {
    const f = makeController({
      initialSession: session("token-cleared-summary"),
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "10",
            lastCreatedAt: "2026-11-17T10:00:00.000Z",
            cleared: true,
          },
        ],
        cleared: [],
      }),
      getHistory: async () => ({ hasMore: false, messages: [] }),
    });
    await (
      f.controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token-cleared-summary");
    expect(chatFor(f.controller, bobId)).toMatchObject({
      cleared: true,
      messages: [],
      lastCreatedAt: "2026-11-17T10:00:00.000Z",
    });
    f.controller.stop();

    const hidden = makeController({
      initialSession: session("token-hidden-summary"),
      getConversations: async () => ({
        conversations: [],
        cleared: [{ peerId: bobId, clearedBeforeSeq: "10", hidden: true }],
      }),
    });
    await (
      hidden.controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token-hidden-summary");
    expect(chatFor(hidden.controller, bobId)).toBeUndefined();
    hidden.controller.stop();
  });

  it("keeps an unsent message when the cleared list reloads while offline", async () => {
    vi.stubGlobal("window", {});
    const outbox = makeOutbox();
    let clearedBeforeSeq = "10";
    const historyClientMsgId = "12".padStart(32, "0");
    const historyRow = {
      id: "history-12",
      seq: "12",
      direction: "out" as const,
      clientMsgId: historyClientMsgId,
      payload: encryptHistoryEntry({
        historyKey: alice.historyKey,
        senderId: aliceId,
        clientMsgId: historyClientMsgId,
        peerId: bobId,
        text: "history 12",
        sentAt: Date.now(),
      }),
      createdAt: new Date().toISOString(),
      deliveredAt: null,
    };
    const f = makeController({
      initialSession: session("token-outbox-cleared"),
      random: () => 0,
      outbox: outbox.store,
      getConversations: async () => ({
        conversations: [
          { peerId: bobId, lastSeq: "12", lastCreatedAt: future() },
        ],
        cleared: [{ peerId: bobId, clearedBeforeSeq }],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({ hasMore: false, messages: [historyRow] }),
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await waitFor(() => chatFor(f.controller, bobId)?.historyLoaded === true);
    expect(
      chatFor(f.controller, bobId)?.messages.map((item) => item.seq),
    ).toEqual(["12"]);

    f.sockets[0]!.close(1006);
    await waitFor(
      () => f.controller.getSnapshot().connectionState === "offline",
    );
    await f.controller.sendText("offline message");
    expect(outbox.queued).toHaveLength(1);
    const clientMsgId = outbox.queued[0]!.clientMsgId;
    expect(outbox.queued[0]!.to).toBe(bobId);

    clearedBeforeSeq = "12";
    await (
      f.controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token-outbox-cleared");

    const chat = chatFor(f.controller, bobId);
    expect(chat?.messages.map((message) => message.text)).toEqual([
      "offline message",
    ]);
    expect(chat?.messages[0]?.seq).toBeUndefined();
    expect(outbox.queued.map((frame) => frame.clientMsgId)).toEqual([
      clientMsgId,
    ]);

    await waitFor(() => f.sockets.length === 2, 3000);
    await authenticate(f.sockets[1]!);
    await waitFor(() =>
      f.sockets[1]!.decoded().some(
        (frame) => frame.type === "send" && frame.clientMsgId === clientMsgId,
      ),
    );
    f.controller.stop();
  });

  it("restores unsent messages of cleared chats from the outbox after reload", async () => {
    vi.stubGlobal("window", {});
    for (const hidden of [false, true]) {
      const clientMsgId = (hidden ? "2" : "1").padStart(32, "0");
      const text = hidden ? "hidden unsent" : "visible unsent";
      const outbox = makeOutbox([queuedFrame(bobId, clientMsgId, text)]);
      const f = makeController({
        initialSession: session(`token-reload-${hidden}`),
        outbox: outbox.store,
        getConversations: async () => ({
          conversations: hidden
            ? []
            : [{ peerId: bobId, lastSeq: "10", lastCreatedAt: future() }],
          cleared: [{ peerId: bobId, clearedBeforeSeq: "10", hidden }],
        }),
        getContacts: async () => ({ version: "0", blob: null }),
        getHistory: async () => ({ hasMore: false, messages: [] }),
      });
      f.controller.start();
      await waitFor(() => f.sockets.length === 1);
      await authenticate(f.sockets[0]!);
      await waitFor(() =>
        f.sockets[0]!.decoded().some(
          (frame) => frame.type === "send" && frame.clientMsgId === clientMsgId,
        ),
      );
      const chat = chatFor(f.controller, bobId);
      expect(chat?.messages.map((message) => message.text)).toEqual([text]);
      expect(chat?.messages[0]?.seq).toBeUndefined();
      expect(outbox.queued.map((frame) => frame.clientMsgId)).toEqual([
        clientMsgId,
      ]);
      f.controller.stop();
    }
  });

  it("clears the queues when a live conversation_cleared frame arrives", async () => {
    vi.stubGlobal("window", {});
    const outbox = makeOutbox();
    const f = makeController({
      initialSession: session("token-live-clear-queue"),
      random: () => 0,
      outbox: outbox.store,
      getConversations: async () => ({
        conversations: [
          { peerId: bobId, lastSeq: "1", lastCreatedAt: future() },
        ],
        cleared: [],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({ hasMore: false, messages: [] }),
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await waitFor(() => chatFor(f.controller, bobId)?.historyLoaded === true);
    f.sockets[0]!.close(1006);
    await waitFor(
      () => f.controller.getSnapshot().connectionState === "offline",
    );
    await f.controller.sendText("live clear");
    const connection = (
      f.controller as unknown as {
        connection: { outbox: Map<string, unknown> };
      }
    ).connection;
    expect(connection.outbox.size).toBe(1);

    await deliverFrame(f.controller, {
      type: "conversation_cleared",
      peerId: bobId,
      clearedBeforeSeq: "5",
    });
    expect(chatFor(f.controller, bobId)?.messages).toEqual([]);
    expect(outbox.queued).toEqual([]);
    expect(connection.outbox.size).toBe(0);
    f.controller.stop();
  });

  it("loads valid server unread counts and defaults invalid or excluded chats to zero", async () => {
    const invalidValues = [undefined, "5", 2.5, -1, 1000] as const;
    const conversations = [
      { peerId: bobId, unreadCount: 3 },
      ...invalidValues.map((unreadCount, index) => ({
        peerId: `invalid-${index}`,
        unreadCount: unreadCount as number | undefined,
      })),
      { peerId: aliceId, unreadCount: 4 },
      { peerId: charlieId, unreadCount: 5 },
    ].map((item) => ({
      lastSeq: "1",
      lastCreatedAt: "2026-11-17T10:00:00.000Z",
      peerId: item.peerId,
      ...(item.unreadCount === undefined
        ? {}
        : { unreadCount: item.unreadCount as number }),
    }));
    const f = makeController({
      initialSession: session("token-server-unread"),
      getConversations: async () => ({ conversations, cleared: [] }),
    });
    await f.controller.openChat(charlieId);
    await (
      f.controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token-server-unread");
    expect(chatFor(f.controller, bobId)?.unreadCount).toBe(3);
    for (const [index] of invalidValues.entries())
      expect(chatFor(f.controller, `invalid-${index}`)?.unreadCount).toBe(0);
    expect(chatFor(f.controller, aliceId)?.unreadCount).toBe(0);
    expect(chatFor(f.controller, charlieId)?.unreadCount).toBe(0);
    f.controller.stop();
  });

  it("replaces a live unread count with the server summary count", async () => {
    const f = makeController({
      initialSession: session("token-server-merge"),
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "1",
            lastCreatedAt: "2026-11-17T10:00:00.000Z",
            unreadCount: 2,
          },
        ],
        cleared: [],
      }),
    });
    await deliverFrame(f.controller, {
      type: "message",
      id: "unread-before-list",
      from: bobId,
      seq: "1",
      ciphertext: encryptTextMessage({
        senderEncryptionPrivateKey: bob.encryption.privateKey,
        recipientEncryptionPublicKey: alice.encryption.publicKey,
        senderId: bobId,
        recipientId: aliceId,
        text: "live unread",
        sentAt: Date.now(),
      }),
      createdAt: new Date().toISOString(),
    });
    expect(chatFor(f.controller, bobId)?.unreadCount).toBe(1);
    await (
      f.controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token-server-merge");
    expect(chatFor(f.controller, bobId)?.unreadCount).toBe(2);
    f.controller.stop();
  });

  it("does not count live frames already included in the conversation summary", async () => {
    const f = makeController({
      initialSession: session("token-summary-seq"),
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "10",
            lastCreatedAt: "2026-11-17T10:00:00.000Z",
            unreadCount: 2,
          },
        ],
        cleared: [],
      }),
    });
    await (
      f.controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token-summary-seq");
    let sentAt = Date.now();
    const deliver = (id: string, seq?: string) => {
      sentAt++;
      return deliverFrame(f.controller, {
        type: "message",
        id,
        from: bobId,
        ...(seq === undefined ? {} : { seq }),
        ciphertext: encryptTextMessage({
          senderEncryptionPrivateKey: bob.encryption.privateKey,
          recipientEncryptionPublicKey: alice.encryption.publicKey,
          senderId: bobId,
          recipientId: aliceId,
          text: id,
          sentAt,
        }),
        createdAt: new Date().toISOString(),
      });
    };

    await deliver("summary-before", "9");
    expect(chatFor(f.controller, bobId)?.unreadCount).toBe(2);
    expect(chatFor(f.controller, bobId)?.messages.at(-1)).toMatchObject({
      id: "summary-before",
      text: "summary-before",
    });
    expect(chatFor(f.controller, bobId)?.messages.at(-1)).not.toHaveProperty(
      "countedUnread",
    );

    await deliver("summary-boundary", "10");
    expect(chatFor(f.controller, bobId)?.unreadCount).toBe(2);
    expect(chatFor(f.controller, bobId)?.messages.at(-1)).not.toHaveProperty(
      "countedUnread",
    );

    await deliver("summary-after", "11");
    expect(chatFor(f.controller, bobId)?.unreadCount).toBe(3);
    expect(chatFor(f.controller, bobId)?.messages.at(-1)).toMatchObject({
      countedUnread: true,
    });

    await deliver("summary-no-seq");
    expect(chatFor(f.controller, bobId)?.unreadCount).toBe(4);
    expect(chatFor(f.controller, bobId)?.messages.at(-1)).toMatchObject({
      countedUnread: true,
    });
    f.controller.stop();
  });

  it("counts sequenced live frames for peers absent from the loaded list", async () => {
    const f = makeController({
      initialSession: session("token-summary-peer-missing"),
      getConversations: async () => ({
        conversations: [],
        cleared: [],
      }),
    });
    await (
      f.controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token-summary-peer-missing");
    await deliverFrame(f.controller, {
      type: "message",
      id: "missing-peer-frame",
      from: bobId,
      seq: "9",
      ciphertext: encryptTextMessage({
        senderEncryptionPrivateKey: bob.encryption.privateKey,
        recipientEncryptionPublicKey: alice.encryption.publicKey,
        senderId: bobId,
        recipientId: aliceId,
        text: "new peer",
        sentAt: Date.now(),
      }),
      createdAt: new Date().toISOString(),
    });
    expect(chatFor(f.controller, bobId)?.unreadCount).toBe(1);
    expect(chatFor(f.controller, bobId)?.messages[0]).toMatchObject({
      countedUnread: true,
    });
    f.controller.stop();
  });

  it("keeps messages in the active chat out of the unread count", async () => {
    const f = makeController({
      initialSession: session("token-active-summary-peer"),
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "10",
            lastCreatedAt: "2026-11-17T10:00:00.000Z",
            unreadCount: 2,
          },
        ],
        cleared: [],
      }),
    });
    await (
      f.controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token-active-summary-peer");
    f.controller.selectChat(bobId);
    await deliverFrame(f.controller, {
      type: "message",
      id: "active-summary-frame",
      from: bobId,
      seq: "9",
      ciphertext: encryptTextMessage({
        senderEncryptionPrivateKey: bob.encryption.privateKey,
        recipientEncryptionPublicKey: alice.encryption.publicKey,
        senderId: bobId,
        recipientId: aliceId,
        text: "active chat",
        sentAt: Date.now(),
      }),
      createdAt: new Date().toISOString(),
    });
    expect(chatFor(f.controller, bobId)?.unreadCount).toBe(0);
    expect(chatFor(f.controller, bobId)?.messages[0]).not.toHaveProperty(
      "countedUnread",
    );
    f.controller.stop();
  });

  it("replaces a local live unread count when the server summary is lower", async () => {
    const f = makeController({
      initialSession: session("token-summary-lower-unread"),
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "1",
            lastCreatedAt: "2026-11-17T10:00:00.000Z",
            unreadCount: 0,
          },
        ],
        cleared: [],
      }),
    });
    await deliverFrame(f.controller, {
      type: "message",
      id: "unread-before-zero-summary",
      from: bobId,
      seq: "1",
      ciphertext: encryptTextMessage({
        senderEncryptionPrivateKey: bob.encryption.privateKey,
        recipientEncryptionPublicKey: alice.encryption.publicKey,
        senderId: bobId,
        recipientId: aliceId,
        text: "live unread",
        sentAt: Date.now(),
      }),
      createdAt: new Date().toISOString(),
    });
    expect(chatFor(f.controller, bobId)?.unreadCount).toBe(1);
    await (
      f.controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token-summary-lower-unread");
    expect(chatFor(f.controller, bobId)?.unreadCount).toBe(0);
    f.controller.stop();
  });

  it("a new message makes a cleared chat non-cleared", async () => {
    const f = makeController();
    await deliverFrame(f.controller, {
      type: "conversation_cleared",
      peerId: bobId,
      clearedBeforeSeq: "10",
    });
    const ciphertext = encryptTextMessage({
      senderEncryptionPrivateKey: bob.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: bobId,
      recipientId: aliceId,
      text: "new after clear",
      sentAt: Date.now(),
    });
    await deliverFrame(f.controller, {
      type: "message",
      id: "message-after-clear",
      from: bobId,
      seq: "11",
      ciphertext,
      createdAt: new Date().toISOString(),
    });
    expect(isClearedChat(chatFor(f.controller, bobId))).toBe(false);
    expect(chatFor(f.controller, bobId)?.cleared).toBe(false);
    f.controller.stop();
  });

  it("refresh removes a missing active chat but preserves Saved messages", async () => {
    let conversations = [
      { peerId: bobId, lastSeq: "1", lastCreatedAt: future() },
    ];
    const f = makeController({
      initialSession: session("token-refresh-delete"),
      getConversations: async () => ({ conversations, cleared: [] }),
      getHistory: async () => ({ hasMore: false, messages: [] }),
    });
    const refresh = () =>
      (
        f.controller as unknown as {
          refreshHistoryHeads(): Promise<void>;
        }
      ).refreshHistoryHeads();
    await (
      f.controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token-refresh-delete");
    f.controller.selectChat(bobId);
    conversations = [];
    await refresh();
    expect(chatFor(f.controller, bobId)).toBeUndefined();
    expect(f.controller.getSnapshot().activePeer).toBe("");
    await f.controller.openChat(aliceId);
    await refresh();
    expect(chatFor(f.controller, aliceId)).toBeDefined();
    expect(f.controller.getSnapshot().activePeer).toBe(aliceId);
    f.controller.stop();
  });

  it("stops before-history pagination when a fetched row reaches the clear threshold", async () => {
    let historyCalls = 0;
    const f = makeController({
      initialSession: session("token-clear-pagination"),
      getHistory: async () => {
        historyCalls++;
        if (historyCalls === 1) return { hasMore: true, messages: [] };
        return {
          hasMore: true,
          messages: [
            {
              id: "old-row",
              seq: "10",
              direction: "out" as const,
              clientMsgId: "11111111111111111111111111111111",
              payload: "",
              createdAt: future(),
              deliveredAt: null,
              deleted: true,
            },
          ],
        };
      },
      outbox: {
        list: async () => [],
        put: async () => undefined,
        remove: async () => undefined,
        clear: async () => undefined,
      },
    });
    await f.controller.openChat(bobId);
    await waitFor(() => chatFor(f.controller, bobId)?.historyLoaded === true);
    await (
      f.controller as unknown as {
        applyConversationClear(
          peerId: string,
          seq: string,
          hidden: boolean,
          fromList: boolean,
        ): Promise<void>;
      }
    ).applyConversationClear(bobId, "10", false, true);
    await f.controller.loadHistory(bobId);
    expect(chatFor(f.controller, bobId)?.hasMore).toBe(false);
    expect(chatFor(f.controller, bobId)?.messages).toEqual([]);
    f.controller.stop();
  });

  it("chatPreview returns the cleared label before loading and no longer after a message", () => {
    const labels = {
      loading: "Loading…",
      decryptFailed: "Could not decrypt",
      noMessages: "No messages",
      cleared: "Chat cleared",
      you: "You",
    };
    const chat = {
      peerId: bobId,
      messages: [],
      unreadCount: 0,
      cleared: true,
      loadingHistory: true,
    };
    expect(isClearedChat(chat)).toBe(true);
    expect(chatPreview(chat, labels)).toBe("Chat cleared");
    expect(
      chatPreview(
        {
          ...chat,
          loadingHistory: false,
          messages: [
            {
              id: "message",
              text: "New message",
              direction: "in",
              createdAt: future(),
              arrivalOrder: 1,
            },
          ],
        },
        labels,
      ),
    ).toBe("New message");
  });

  it("keeps the chat unchanged when deleting it fails", async () => {
    const f = makeController({
      initialSession: session("token-delete-failure"),
      deleteConversation: async () => {
        throw new TypeError("offline");
      },
      getHistory: async () => ({ hasMore: false, messages: [] }),
    });
    await f.controller.openChat(bobId);
    const deleted = await f.controller.clearChat(bobId);
    expect(deleted).toBe(false);
    expect(
      f.controller.getSnapshot().chats.map((chat) => chat.peerId),
    ).toContain(bobId);
    expect(f.controller.getSnapshot().error).toBe("delete_failed");
    f.controller.stop();
  });

  it("drops stale server chats on refresh but keeps a chat created this session", async () => {
    let conversations = [
      { peerId: bobId, lastSeq: "1", lastCreatedAt: future() },
    ];
    const f = makeController({
      initialSession: session("token-refresh-clear"),
      getConversations: async () => ({ conversations, cleared: [] }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({ hasMore: false, messages: [] }),
    });
    await (
      f.controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token-refresh-clear");
    expect(
      f.controller.getSnapshot().chats.some((chat) => chat.peerId === bobId),
    ).toBe(true);
    await f.controller.openChat(charlieId);
    conversations = [];
    await (
      f.controller as unknown as {
        refreshHistoryHeads(): Promise<void>;
      }
    ).refreshHistoryHeads();
    expect(f.controller.getSnapshot().chats.map((chat) => chat.peerId)).toEqual(
      [charlieId],
    );
    f.controller.stop();
  });

  it("loads previews from history with at most three requests and twenty chats", async () => {
    vi.stubGlobal("window", {});
    const peers = Array.from({ length: 25 }, (_, index) =>
      index.toString(16).padStart(64, "0"),
    );
    let active = 0;
    let peak = 0;
    const calls: string[] = [];
    const controller = new ChatController(alice, aliceId, session("token"), {
      getConversations: async () => ({
        conversations: peers.map((peerId, index) => ({
          peerId,
          lastSeq: "1",
          lastCreatedAt: new Date(Date.now() - index * 1000).toISOString(),
        })),
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async (peerId) => {
        calls.push(peerId);
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active--;
        if (peerId === peers[0]) {
          const clientMsgId = "00000000000000000000000000000031";
          return {
            hasMore: false,
            messages: [
              {
                id: "preview",
                seq: "1",
                direction: "out",
                clientMsgId,
                payload: encryptHistoryEntry({
                  historyKey: alice.historyKey,
                  senderId: aliceId,
                  clientMsgId,
                  peerId,
                  text: "Latest preview",
                  sentAt: Date.now(),
                }),
                createdAt: new Date().toISOString(),
                deliveredAt: null,
              },
            ],
          };
        }
        return { messages: [], hasMore: false };
      },
    });
    await (
      controller as unknown as { loadAccountData(): Promise<void> }
    ).loadAccountData();
    await waitFor(() => calls.length === 20);
    expect(calls).toHaveLength(20);
    expect(peak).toBeLessThanOrEqual(3);
    expect(controller.getSnapshot().chats[0]?.messages[0]?.text).toBe(
      "Latest preview",
    );
    expect(controller.getSnapshot().error).toBe("");
    controller.stop();
  });

  it("keeps preview history failures quiet and only labels loaded empty chats", async () => {
    vi.stubGlobal("window", {});
    const controller = new ChatController(alice, aliceId, session("token"), {
      getConversations: async () => ({
        conversations: [
          { peerId: bobId, lastSeq: "1", lastCreatedAt: future() },
        ],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      outbox: {
        list: async () => [],
        put: async () => undefined,
        remove: async () => undefined,
        clear: async () => undefined,
      },
      getHistory: async () => {
        throw new ApiError(503, "unavailable");
      },
    });
    await (
      controller as unknown as { loadAccountData(): Promise<void> }
    ).loadAccountData();
    await controller.loadHistory(bobId, { silent: true });
    expect(controller.getSnapshot().error).toBe("");
    expect(
      chatPreview(controller.getSnapshot().chats[0]!, {
        loading: "Loading…",
        decryptFailed: "Could not decrypt",
        noMessages: "No messages",
        cleared: "Chat cleared",
        you: "You",
      }),
    ).toBe("");
    expect(
      chatPreview(
        {
          peerId: bobId,
          messages: [],
          unreadCount: 0,
          hasMore: true,
        },
        {
          loading: "Loading…",
          decryptFailed: "Could not decrypt",
          noMessages: "No messages",
          cleared: "Chat cleared",
          you: "You",
        },
      ),
    ).toBe("");
    expect(
      chatPreview(
        {
          peerId: bobId,
          messages: [],
          unreadCount: 0,
          hasMore: false,
        },
        {
          loading: "Loading…",
          decryptFailed: "Could not decrypt",
          noMessages: "No messages",
          cleared: "Chat cleared",
          you: "You",
        },
      ),
    ).toBe("No messages");
    controller.stop();
  });

  it("moves a chat to the top when a new outgoing message arrives", async () => {
    const now = Date.now();
    const controller = new ChatController(alice, aliceId, session("token"), {
      now: () => now,
      outbox: {
        list: async () => [],
        put: async () => undefined,
        remove: async () => undefined,
        clear: async () => undefined,
      },
      getHistory: async () => ({ messages: [], hasMore: false }),
    });
    const old = new Date(now - 60_000).toISOString();
    (
      controller as unknown as {
        update(patch: { chats: Array<Record<string, unknown>> }): void;
      }
    ).update({
      chats: [
        {
          peerId: bobId,
          messages: [],
          unreadCount: 0,
          hasMore: false,
          lastCreatedAt: old,
        },
        {
          peerId: "c".repeat(64),
          messages: [],
          unreadCount: 0,
          hasMore: false,
          lastCreatedAt: old,
        },
      ],
    });
    controller.selectChat(bobId);
    await controller.sendText("Newest chat message");
    expect(controller.getSnapshot().chats[0]?.peerId).toBe(bobId);
    controller.stop();
  });

  it("backs off account data retries by 2s, 4s, then 8s", async () => {
    const timers: Array<{ callback: () => void; delay: number }> = [];
    let calls = 0;
    const controller = new ChatController(alice, aliceId, session("token"), {
      setTimer: ((callback: TimerHandler, delay?: number) => {
        timers.push({ callback: callback as () => void, delay: Number(delay) });
        return timers.length as unknown as ReturnType<typeof setTimeout>;
      }) as unknown as typeof setTimeout,
      clearTimer: (() => undefined) as typeof clearTimeout,
      getConversations: async () => {
        calls++;
        throw new TypeError("network unavailable");
      },
      getContacts: async () => {
        throw new TypeError("network unavailable");
      },
    });
    const load = (
      controller as unknown as {
        loadAccountData(): Promise<void>;
      }
    ).loadAccountData.bind(controller);
    await load();
    expect(timers.at(-1)?.delay).toBe(2_000);
    timers.at(-1)!.callback();
    await load();
    expect(calls).toBe(2);
    expect(timers.at(-1)?.delay).toBe(4_000);
    timers.at(-1)!.callback();
    await load();
    expect(calls).toBe(3);
    expect(timers.at(-1)?.delay).toBe(8_000);
    controller.stop();
  });

  it("refreshes an expired session once for account data and retries the request", async () => {
    const seenTokens: string[] = [];
    let logins = 0;
    const controller = new ChatController(alice, aliceId, session("expired"), {
      login: async () => {
        logins++;
        return session("fresh");
      },
      getConversations: async (token) => {
        seenTokens.push(token);
        if (token === "expired") throw new ApiError(401, "unauthorized");
        return { conversations: [] };
      },
      getContacts: async () => ({ version: "0", blob: null }),
    });
    await (
      controller as unknown as { loadAccountData(): Promise<void> }
    ).loadAccountData();
    expect(seenTokens).toEqual(["expired", "fresh"]);
    expect(logins).toBe(1);
    controller.stop();
  });

  it("retries contact save on version conflict and overlays the local name", async () => {
    const latest: ContactBookResponse = {
      version: "2",
      blob: encryptContactBook({
        historyKey: alice.historyKey,
        contacts: { [bobId]: "Remote" },
      }),
    };
    let writes = 0;
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => latest,
      putContacts: async (_token, version, blob) => {
        writes++;
        if (writes === 1) throw new ApiError(409, "version_conflict");
        expect(version).toBe("2");
        expect(
          decryptContactBook({ historyKey: alice.historyKey, blob }),
        ).toEqual({ [bobId]: "Local" });
        return { version: "3" };
      },
    });
    expect(await controller.saveContactName(bobId, "  Local  ")).toBe(true);
    expect(writes).toBe(2);
    expect(controller.getSnapshot().contacts[bobId]).toBe("Local");
  });

  it("loads contact descriptions into the snapshot", async () => {
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => ({
        version: "1",
        blob: encryptContactBook({
          historyKey: alice.historyKey,
          contacts: { [bobId]: "Bob" },
          notes: { [bobId]: "Work colleague" },
        }),
      }),
    });
    await (
      controller as unknown as { loadContacts(token: string): Promise<void> }
    ).loadContacts("token");
    expect(controller.getSnapshot().contactNotes).toEqual({
      [bobId]: "Work colleague",
    });
    controller.stop();
  });

  it("loads old contact books with empty descriptions", async () => {
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => ({
        version: "1",
        blob: encryptContactBook({
          historyKey: alice.historyKey,
          contacts: { [bobId]: "Bob" },
        }),
      }),
    });
    await (
      controller as unknown as { loadContacts(token: string): Promise<void> }
    ).loadContacts("token");
    expect(controller.getSnapshot().contactNotes).toEqual({});
    controller.stop();
  });

  it("preserves descriptions when renaming a contact", async () => {
    const initial = encryptContactBook({
      historyKey: alice.historyKey,
      contacts: { [bobId]: "Bob", [aliceId]: "Alice" },
      notes: { [bobId]: "Old friend", [aliceId]: "Other note" },
    });
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => ({ version: "1", blob: initial }),
      putContacts: async (_token, _version, blob) => {
        expect(
          decryptContactBookFull({ historyKey: alice.historyKey, blob }),
        ).toEqual({
          contacts: { [bobId]: "Robert", [aliceId]: "Alice" },
          notes: { [bobId]: "Old friend", [aliceId]: "Other note" },
        });
        return { version: "2" };
      },
    });
    await (
      controller as unknown as { loadContacts(token: string): Promise<void> }
    ).loadContacts("token");
    expect(await controller.saveContactName(bobId, "Robert")).toBe(true);
    controller.stop();
  });

  it("removes a contact description with its empty name", async () => {
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => ({
        version: "1",
        blob: encryptContactBook({
          historyKey: alice.historyKey,
          contacts: { [bobId]: "Bob", [aliceId]: "Alice" },
          notes: { [bobId]: "Remove me", [aliceId]: "Keep me" },
        }),
      }),
      putContacts: async (_token, _version, blob) => {
        expect(
          decryptContactBookFull({ historyKey: alice.historyKey, blob }),
        ).toEqual({
          contacts: { [aliceId]: "Alice" },
          notes: { [aliceId]: "Keep me" },
        });
        return { version: "2" };
      },
    });
    await (
      controller as unknown as { loadContacts(token: string): Promise<void> }
    ).loadContacts("token");
    expect(await controller.saveContactName(bobId, "  ")).toBe(true);
    controller.stop();
  });

  it("does not restore a contact deleted on the other device after conflict", async () => {
    const staleId = "cd".repeat(32);
    let writes = 0;
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => ({
        version: "2",
        blob: encryptContactBook({
          historyKey: alice.historyKey,
          contacts: { [bobId]: "Bob" },
        }),
      }),
      putContacts: async (_token, _version, blob) => {
        writes++;
        if (writes === 1) throw new ApiError(409, "version_conflict");
        expect(
          decryptContactBookFull({ historyKey: alice.historyKey, blob })
            .contacts,
        ).toEqual({ [bobId]: "Bobby" });
        return { version: "3" };
      },
    });
    await (
      controller as unknown as { loadContacts(token: string): Promise<void> }
    ).loadContacts("token");
    // Add a stale local entry to model another device deleting it before this write.
    (
      controller as unknown as { state: { contacts: Record<string, string> } }
    ).state.contacts[staleId] = "Stale";
    expect(await controller.saveContactName(bobId, "Bobby")).toBe(true);
    expect(controller.getSnapshot().contacts).toEqual({ [bobId]: "Bobby" });
    controller.stop();
  });

  it("preserves a description added remotely during a name conflict", async () => {
    const latest = encryptContactBook({
      historyKey: alice.historyKey,
      contacts: { [bobId]: "Remote" },
      notes: { [bobId]: "Added elsewhere" },
    });
    let writes = 0;
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => ({ version: "2", blob: latest }),
      putContacts: async (_token, _version, blob) => {
        writes++;
        if (writes === 1) throw new ApiError(409, "version_conflict");
        expect(
          decryptContactBookFull({ historyKey: alice.historyKey, blob }),
        ).toEqual({
          contacts: { [bobId]: "Local" },
          notes: { [bobId]: "Added elsewhere" },
        });
        return { version: "3" };
      },
    });
    expect(await controller.saveContactName(bobId, "Local")).toBe(true);
    expect(controller.getSnapshot().contactNotes).toEqual({
      [bobId]: "Added elsewhere",
    });
    controller.stop();
  });

  it("leaves the snapshot unchanged when encryption rejects an oversized book", async () => {
    const controller = new ChatController(alice, aliceId, session("token"));
    const before = controller.getSnapshot();
    const encrypt = vi
      .spyOn(cryptoModule, "encryptContactBook")
      .mockImplementation(() => {
        throw new RangeError("Contact book too large");
      });
    expect(await controller.saveContactName(bobId, "Bob")).toBe(false);
    expect(controller.getSnapshot()).toEqual(before);
    encrypt.mockRestore();
    controller.stop();
  });

  it("starts a contact book for an existing account at version zero", async () => {
    let version = "";
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => ({ version: "0", blob: null }),
      putContacts: async (_token, baseVersion) => {
        version = baseVersion;
        return { version: "1" };
      },
    });
    await (
      controller as unknown as { loadContacts(token: string): Promise<void> }
    ).loadContacts("token");
    expect(await controller.saveContactName(bobId, "Bob")).toBe(true);
    expect(version).toBe("0");
    controller.stop();
  });

  it("stops contact conflict retries after three writes", async () => {
    let writes = 0;
    const controller = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => ({ version: String(writes + 1), blob: null }),
      putContacts: async () => {
        writes++;
        throw new ApiError(409, "version_conflict");
      },
    });
    expect(await controller.saveContactName(bobId, "Name")).toBe(false);
    expect(writes).toBe(3);
  });

  it("restores an encrypted queued frame even while account HTTP endpoints are unavailable", async () => {
    vi.stubGlobal("window", {});
    const frame = {
      type: "send" as const,
      clientMsgId: "00000000000000000000000000000002",
      to: bobId,
      ciphertext: "encrypted-message",
      senderCopy: encryptHistoryEntry({
        historyKey: alice.historyKey,
        senderId: aliceId,
        clientMsgId: "00000000000000000000000000000002",
        peerId: bobId,
        text: "unsent text",
        sentAt: Date.now(),
        forwarded: true,
      }),
    };
    const controller = new ChatController(alice, aliceId, session("token"), {
      outbox: {
        list: async () => [frame],
        put: async () => undefined,
        remove: async () => undefined,
        clear: async () => undefined,
      },
      getConversations: async () => {
        throw new Error("offline");
      },
      getContacts: async () => {
        throw new Error("offline");
      },
    });
    controller.start();
    await waitFor(() =>
      controller.getSnapshot().chats.some((chat) => chat.peerId === bobId),
    );
    const message = controller.getSnapshot().chats[0]?.messages[0];
    expect(message?.clientMsgId).toBe(frame.clientMsgId);
    expect(message?.text).toBe("unsent text");
    expect(message?.forwarded).toBe(true);
    expect(message?.frame).toEqual(frame);
    controller.stop();
  });

  it("displays a history placeholder and continues after a broken payload", async () => {
    const controller = new ChatController(alice, aliceId, session("token"), {
      fetchPeerKeys: async () => userKeys(bob),
      getHistory: async () => ({
        hasMore: false,
        messages: [
          {
            id: "ok",
            seq: "1",
            direction: "out",
            clientMsgId: "00000000000000000000000000000001",
            payload: "broken",
            createdAt: "2025-01-01T00:00:00.000Z",
            deliveredAt: null,
          },
        ],
      }),
    });
    await controller.openChat(bobId);
    await waitFor(() => controller.getSnapshot().chats[0]?.hasMore === false);
    expect(controller.getSnapshot().chats[0]?.messages[0]?.decryptFailed).toBe(
      true,
    );
  });

  it("sets outgoing history status from deliveredAt and does not downgrade it", async () => {
    const idSent = "00000000000000000000000000000011";
    const idDelivered = "00000000000000000000000000000012";
    const removed: string[] = [];
    const controller = new ChatController(alice, aliceId, session("token"), {
      outbox: {
        list: async () => [],
        put: async () => undefined,
        remove: async (_userId, id) => {
          removed.push(id);
        },
        clear: async () => undefined,
      },
      fetchPeerKeys: async () => userKeys(bob),
      getHistory: async () => ({
        hasMore: false,
        messages: [
          {
            id: "history-sent",
            seq: "1",
            direction: "out",
            clientMsgId: idSent,
            payload: encryptHistoryEntry({
              historyKey: alice.historyKey,
              senderId: aliceId,
              clientMsgId: idSent,
              peerId: bobId,
              text: "sent history",
              sentAt: Date.now(),
            }),
            createdAt: new Date().toISOString(),
            deliveredAt: null,
          },
          {
            id: "history-delivered",
            seq: "2",
            direction: "out",
            clientMsgId: idDelivered,
            payload: encryptHistoryEntry({
              historyKey: alice.historyKey,
              senderId: aliceId,
              clientMsgId: idDelivered,
              peerId: bobId,
              text: "delivered history",
              sentAt: Date.now(),
            }),
            createdAt: new Date().toISOString(),
            deliveredAt: new Date().toISOString(),
          },
        ],
      }),
    });
    await controller.openChat(bobId);
    await waitFor(() => controller.getSnapshot().chats[0]?.hasMore === false);
    await waitFor(() => removed.length === 2);
    const messages = controller.getSnapshot().chats[0]!.messages;
    expect(messages.map((message) => message.status)).toEqual([
      "sent",
      "delivered",
    ]);
    expect(removed).toEqual([idSent, idDelivered]);
    expect(
      mergeMessages(
        [{ ...messages[1]!, status: "delivered" }],
        [{ ...messages[1]!, status: "sending" }],
      )[0]!.status,
    ).toBe("delivered");
    expect(
      mergeMessages(
        [{ ...messages[0]!, status: "sent" }],
        [{ ...messages[0]!, status: "sending" }],
      )[0]!.status,
    ).toBe("sent");
    expect(
      mergeMessages(
        [{ ...messages[1]!, status: "read" }],
        [{ ...messages[1]!, status: "delivered" }],
      )[0]!.status,
    ).toBe("read");
    controller.stop();
  });

  it("applies peer read markers from history and live frames", async () => {
    const id = "00000000000000000000000000000021";
    const controller = new ChatController(alice, aliceId, session("token"), {
      fetchPeerKeys: async () => userKeys(bob),
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: "7",
        messages: [
          {
            id: "history-read",
            seq: "7",
            direction: "out",
            clientMsgId: id,
            payload: encryptHistoryEntry({
              historyKey: alice.historyKey,
              senderId: aliceId,
              clientMsgId: id,
              peerId: bobId,
              text: "read",
              sentAt: Date.now(),
            }),
            createdAt: new Date().toISOString(),
            deliveredAt: null,
          },
        ],
      }),
    });
    await controller.openChat(bobId);
    await waitFor(() => controller.getSnapshot().chats[0]?.hasMore === false);
    expect(controller.getSnapshot().chats[0]?.messages[0]?.status).toBe("read");
    controller.stop();
  });

  it("marks outgoing messages read through the live receipt frame", async () => {
    const f = makeController({
      initialSession: session("token"),
      getHistory: async () => ({ messages: [], hasMore: false }),
    });
    f.controller.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await f.controller.sendText("outgoing");
    const sent = f.sockets[0]!.decoded().find((frame) => frame.type === "send");
    f.sockets[0]!.frame({
      type: "sent",
      clientMsgId: sent!.clientMsgId,
      id: "server-message-id",
      seq: "12",
      createdAt: new Date().toISOString(),
    });
    await waitFor(
      () => f.controller.getSnapshot().chats[0]?.messages[0]?.seq === "12",
    );
    f.sockets[0]!.frame({
      type: "read",
      from: bobId,
      upToSeq: "12",
      readAt: new Date().toISOString(),
    });
    await waitFor(
      () => f.controller.getSnapshot().chats[0]?.messages[0]?.status === "read",
    );
    f.controller.stop();
  });

  it("sends one debounced read marker only while the tab is visible", async () => {
    const f = makeController({
      initialSession: session("token"),
      isVisible: () => true,
      getHistory: async () => ({ messages: [], hasMore: false }),
    });
    f.controller.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    f.sockets[0]!.frame({
      type: "message",
      id: "incoming-duplicate",
      from: bobId,
      seq: "9",
      createdAt: new Date().toISOString(),
      ciphertext: "invalid",
    });
    await waitFor(() =>
      f.controller
        .getSnapshot()
        .chats.some(
          (chat) => chat.peerId === bobId && chat.messages.length > 0,
        ),
    );
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(
      f.sockets[0]!.decoded().filter((frame) => frame.type === "read"),
    ).toEqual([{ type: "read", peerId: bobId, upToSeq: "9" }]);
    f.sockets[0]!.frame({
      type: "message",
      id: "incoming",
      from: bobId,
      seq: "9",
      createdAt: new Date().toISOString(),
      ciphertext: "invalid",
    });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(
      f.sockets[0]!.decoded().filter((frame) => frame.type === "read"),
    ).toHaveLength(1);
    f.controller.stop();

    const hidden = makeController({
      initialSession: session("token"),
      isVisible: () => false,
      getHistory: async () => ({ messages: [], hasMore: false }),
    });
    hidden.controller.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await authenticate(hidden.sockets[0]!);
    await hidden.controller.openChat(bobId);
    hidden.sockets[0]!.frame({
      type: "message",
      id: "hidden",
      from: bobId,
      seq: "10",
      createdAt: new Date().toISOString(),
      ciphertext: "invalid",
    });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(
      hidden.sockets[0]!.decoded().filter((frame) => frame.type === "read"),
    ).toHaveLength(0);
    hidden.controller.stop();
  });

  it("resends an unconfirmed frame after reconnect with the same payload and clientMsgId", async () => {
    vi.useFakeTimers();
    const f = makeController({
      initialSession: session("token-a"),
      random: () => 0,
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await f.controller.openChat(bobId);
    await f.controller.sendText("first survives disconnect");
    await f.controller.sendText("second survives disconnect");
    const firstFrames = f.sockets[0]!.decoded().filter(
      (frame) => frame.type === "send",
    );
    expect(firstFrames).toHaveLength(2);
    f.sockets[0]!.close(1006);
    await vi.advanceTimersByTimeAsync(799);
    expect(f.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.sockets).toHaveLength(2);
    f.sockets[1]!.open();
    f.sockets[1]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    expect(
      f.sockets[1]!.decoded().filter((frame) => frame.type === "send"),
    ).toEqual(firstFrames);
    f.controller.stop();
  });

  it("limits immediate 4401 re-login to one and backs off later failures; stop prevents retries", async () => {
    vi.useFakeTimers();
    const f = makeController({
      initialSession: session("start-token"),
      random: () => 0,
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.close(4401);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.getLoginCount()).toBe(1);
    expect(f.sockets).toHaveLength(2);
    f.sockets[1]!.close(4401);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.getLoginCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(799);
    expect(f.getLoginCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.getLoginCount()).toBe(2);
    expect(f.sockets).toHaveLength(3);
    f.sockets[2]!.open();
    f.sockets[2]!.close(4401);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.getLoginCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(1_599);
    expect(f.getLoginCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.getLoginCount()).toBe(3);
    expect(f.sockets).toHaveLength(4);
    f.sockets[3]!.open();
    f.sockets[3]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[3]!.close(4401);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.getLoginCount()).toBe(4);
    expect(f.sockets).toHaveLength(5);
    f.controller.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.getLoginCount()).toBe(4);
    expect(f.sockets).toHaveLength(5);
  });

  it("retries a failed login while offline and connects when the server returns", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const sockets: TestSocket[] = [];
    const onDeviceRevoked = vi.fn();
    const f = makeController({
      onDeviceRevoked,
      login: async () => {
        attempts++;
        if (attempts === 1) throw new ApiError(401, "invalid_credentials");
        return session("online-token");
      },
      socketFactory: () => {
        const socket = new TestSocket();
        sockets.push(socket);
        return socket;
      },
      random: () => 0,
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.controller.getSnapshot().connectionState).toBe("offline");
    await vi.advanceTimersByTimeAsync(800);
    await Promise.resolve();
    expect(attempts).toBe(2);
    expect(onDeviceRevoked).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(1);
    sockets[0]!.open();
    sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.controller.getSnapshot().connectionState).toBe("connected");
    f.controller.stop();
  });
  it("handles device revocation once during account loading", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const onDeviceRevoked = vi.fn();
    const f = makeController({
      initialSession: session("initial-token"),
      login: async () => {
        throw new DeviceRevokedError();
      },
      getConversations: async () => {
        throw new DeviceRevokedError();
      },
      getContacts: async () => ({ version: "0", blob: null }),
      onDeviceRevoked,
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.controller.getSnapshot().error).not.toBe("server_unavailable");
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.close(4401);
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    expect(onDeviceRevoked).toHaveBeenCalledTimes(1);
    expect(f.getLoginCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onDeviceRevoked).toHaveBeenCalledTimes(1);
    expect(f.getLoginCount()).toBe(1);
    f.controller.stop();
    vi.useRealTimers();
  });
});

describe("ChatController edits in place", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const sentAt = 1_700_000_000_000;
  const rowTime = (offset = 0) => new Date(sentAt + offset).toISOString();
  const peerText = (
    target: string,
    text: string,
    rev?: number,
    replyTo?: ChatMessage["replyTo"],
    forwarded?: boolean,
  ) =>
    encryptTextMessage({
      senderEncryptionPrivateKey: bob.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: bobId,
      recipientId: aliceId,
      text,
      sentAt,
      messageId: target,
      ...(rev === undefined ? {} : { rev }),
      ...(replyTo === undefined ? {} : { replyTo }),
      ...(forwarded === undefined ? {} : { forwarded }),
    });
  /* The sender copy of an edit keeps the message ID and the original sent time. */
  const ownCopy = (input: {
    clientMsgId: string;
    peerId?: string;
    target: string;
    text: string;
    rev: number;
    replyTo?: ChatMessage["replyTo"];
  }) =>
    encryptHistoryEntry({
      historyKey: alice.historyKey,
      clientMsgId: input.clientMsgId,
      peerId: input.peerId ?? bobId,
      senderId: aliceId,
      messageId: input.target,
      text: input.text,
      sentAt,
      rev: input.rev,
      ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }),
    });
  const chatOf = (f: { controller: ChatController }, peerId: string) =>
    f.controller.getSnapshot().chats.find((chat) => chat.peerId === peerId);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const connected = async (
    options: Parameters<typeof makeController>[0] = {},
  ) => {
    const f = makeController({
      initialSession: session("token-a"),
      ...options,
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    return f;
  };
  const deliver = (
    f: { sockets: TestSocket[] },
    row: { id: string; seq: string; ciphertext: string; from?: string },
  ) =>
    f.sockets[0]!.frame({
      type: "message",
      id: row.id,
      from: row.from ?? bobId,
      seq: row.seq,
      ciphertext: row.ciphertext,
      createdAt: rowTime(Number(row.seq) * 500),
    });
  const update = (
    f: { sockets: TestSocket[] },
    row: {
      id: string;
      from: string;
      to: string;
      seq: string;
      changeSeq: string;
      payload: string;
    },
  ) => f.sockets[0]!.frame({ type: "message_updated", ...row });
  /* Sends your own text and lets the server confirm its row. */
  const sendFromAlice = async (
    f: { controller: ChatController; sockets: TestSocket[] },
    peerId: string,
    text: string,
    replyTo?: ChatMessage["replyTo"],
  ) => {
    await f.controller.sendText(text, replyTo);
    const pending = chatOf(f, peerId)!.messages.at(-1)!;
    f.sockets[0]!.frame({
      type: "sent",
      clientMsgId: pending.clientMsgId!,
      id: "row-1",
      seq: "1",
      createdAt: rowTime(),
    });
    await waitFor(
      () =>
        chatOf(f, peerId)!.messages.find(
          (message) => message.clientMsgId === pending.clientMsgId,
        )?.status === "sent",
    );
    return chatOf(f, peerId)!.messages.find(
      (message) => message.clientMsgId === pending.clientMsgId,
    )!;
  };
  /* An own message loaded from history, so no live confirmation is needed. */
  const historyRow = (input: {
    rowId: string;
    seq: string;
    clientMsgId: string;
    text: string;
    target?: string;
    offset?: number;
  }) => ({
    id: input.rowId,
    seq: input.seq,
    direction: "out" as const,
    clientMsgId: input.clientMsgId,
    payload: encryptHistoryEntry({
      historyKey: alice.historyKey,
      clientMsgId: input.clientMsgId,
      peerId: bobId,
      senderId: aliceId,
      ...(input.target === undefined ? {} : { messageId: input.target }),
      text: input.text,
      sentAt,
    }),
    createdAt: rowTime(input.offset ?? 0),
    deliveredAt: null,
  });
  /* Drops the cached peer key so the next request has to fetch it again. */
  const dropCachedPeerKey = (
    f: { controller: ChatController },
    peerId: string,
  ) => {
    const internals = f.controller as unknown as {
      peerKeys: Map<string, Uint8Array>;
    };
    internals.peerKeys.delete(peerId);
  };
  /* Drops the socket and signs in on the next one, as after a lost connection. */
  const reconnect = async (f: { sockets: TestSocket[] }) => {
    f.sockets.at(-1)!.close(1006);
    await vi.advanceTimersByTimeAsync(1500);
    await vi.advanceTimersByTimeAsync(0);
    const socket = f.sockets.at(-1)!;
    socket.open();
    socket.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
  };
  const emptyOutbox = {
    list: async () => [],
    put: async () => undefined,
    remove: async () => undefined,
    clear: async () => undefined,
  };

  it("replaces the text of your own message with a PUT of the same row", async () => {
    const puts: Array<{
      id: string;
      ciphertext: string;
      senderCopy: string;
      token: string;
    }> = [];
    const f = await connected({
      updateMessage: async (id, ciphertext, senderCopy, token) => {
        puts.push({ id, ciphertext, senderCopy, token });
      },
    });
    await f.controller.openChat(bobId);
    const replyTo = {
      id: newReplayMessageId(),
      author: "other" as const,
      preview: "original quoted text",
    };
    const mine = await sendFromAlice(f, bobId, "hello", replyTo);
    const createdAt = mine.createdAt;
    expect(
      await f.controller.sendEdit(bobId, mine.replayId!, "hello v2"),
    ).toEqual({ ok: true });
    expect(puts).toHaveLength(1);
    expect(puts[0]!.id).toBe("row-1");
    expect(puts[0]!.token).toBe("token-a");
    /* The peer opens the ciphertext, the author's devices the sender copy. */
    expect(
      decryptTextMessage({
        recipientEncryptionPrivateKey: bob.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aliceId,
        recipientId: bobId,
        ciphertext: puts[0]!.ciphertext,
      }),
    ).toMatchObject({
      type: "text",
      id: mine.replayId,
      rev: 1,
      text: "hello v2",
      sentAt: mine.sentAt,
      replyTo,
    });
    expect(
      decryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId: mine.clientMsgId!,
        senderId: aliceId,
        peerId: bobId,
        entry: puts[0]!.senderCopy,
      }),
    ).toMatchObject({
      type: "text",
      id: mine.replayId,
      rev: 1,
      text: "hello v2",
      sentAt: mine.sentAt,
      replyTo,
    });
    const chat = chatOf(f, bobId)!;
    expect(chat.messages).toHaveLength(1);
    expect(chat.messages[0]).toMatchObject({
      id: "row-1",
      text: "hello v2",
      rev: 1,
      edited: true,
      status: "sent",
      seq: "1",
      createdAt,
      replyTo,
    });
    /* Nothing travels through the queue or the socket for an edit. */
    expect(
      f.sockets[0]!.decoded().filter((frame) => frame.type === "send"),
    ).toHaveLength(1);
    f.controller.stop();
  });

  it("keeps forwarded when your own message is edited", async () => {
    const puts: Array<{ ciphertext: string; senderCopy: string }> = [];
    const f = await connected({
      updateMessage: async (_id, ciphertext, senderCopy) => {
        puts.push({ ciphertext, senderCopy });
      },
    });
    await f.controller.openChat(bobId);
    await f.controller.sendText("hello", undefined, true);
    const pending = chatOf(f, bobId)!.messages.at(-1)!;
    expect(pending.forwarded).toBe(true);
    f.sockets[0]!.frame({
      type: "sent",
      clientMsgId: pending.clientMsgId!,
      id: "row-1",
      seq: "1",
      createdAt: rowTime(),
    });
    await waitFor(
      () =>
        chatOf(f, bobId)!.messages.find(
          (message) => message.clientMsgId === pending.clientMsgId,
        )?.status === "sent",
    );
    const mine = chatOf(f, bobId)!.messages.find(
      (message) => message.clientMsgId === pending.clientMsgId,
    )!;
    expect(
      await f.controller.sendEdit(bobId, mine.replayId!, "hello v2"),
    ).toEqual({ ok: true });
    expect(puts).toHaveLength(1);
    expect(
      decryptTextMessage({
        recipientEncryptionPrivateKey: bob.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aliceId,
        recipientId: bobId,
        ciphertext: puts[0]!.ciphertext,
      }),
    ).toMatchObject({ text: "hello v2", rev: 1, forwarded: true });
    expect(
      decryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId: mine.clientMsgId!,
        senderId: aliceId,
        peerId: bobId,
        entry: puts[0]!.senderCopy,
      }),
    ).toMatchObject({ text: "hello v2", rev: 1, forwarded: true });
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      text: "hello v2",
      rev: 1,
      edited: true,
      forwarded: true,
    });
    expect(chatOf(f, bobId)!.messages[0]!.replyTo).toBeUndefined();
    f.controller.stop();
  });

  it("keeps the forwarded flag of a peer message when it is edited", async () => {
    const target = newReplayMessageId();
    const f = await connected();
    deliver(f, {
      id: "row-1",
      seq: "1",
      ciphertext: peerText(target, "original", undefined, undefined, true),
    });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    expect(chatOf(f, bobId)!.messages[0]!.forwarded).toBe(true);
    update(f, {
      id: "row-1",
      from: bobId,
      to: aliceId,
      seq: "1",
      changeSeq: "9",
      payload: peerText(target, "edited", 1, undefined, true),
    });
    await waitFor(() => chatOf(f, bobId)?.messages[0]?.text === "edited");
    expect(chatOf(f, bobId)!.messages[0]!.forwarded).toBe(true);
    f.controller.stop();
  });

  it("grows the revision and refuses edits above one hundred", async () => {
    const f = await connected({ updateMessage: async () => undefined });
    await f.controller.openChat(bobId);
    const mine = await sendFromAlice(f, bobId, "v0");
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "v1")).toEqual({
      ok: true,
    });
    expect(chatOf(f, bobId)!.messages[0]!.rev).toBe(1);
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "v2")).toEqual({
      ok: true,
    });
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "v3")).toEqual({
      ok: true,
    });
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      text: "v3",
      rev: 3,
      edited: true,
    });
    /* Another device of the author reports revision 99 through its copy. */
    update(f, {
      id: "row-1",
      from: aliceId,
      to: bobId,
      seq: "1",
      changeSeq: "4",
      payload: ownCopy({
        clientMsgId: mine.clientMsgId!,
        target: mine.replayId!,
        text: "v99",
        rev: 99,
      }),
    });
    await waitFor(() => chatOf(f, bobId)?.messages[0]?.rev === 99);
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "v100")).toEqual({
      ok: true,
    });
    expect(chatOf(f, bobId)!.messages[0]!.rev).toBe(100);
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "v101")).toEqual({
      ok: false,
      error: "edit_limit",
    });
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("v100");
    f.controller.stop();
  });

  it("reports an unknown, an unreachable and an erased message", async () => {
    const failures: unknown[] = [];
    const f = await connected({
      updateMessage: async () => {
        const failure = failures.shift();
        if (failure) throw failure;
      },
    });
    await f.controller.openChat(bobId);
    const mine = await sendFromAlice(f, bobId, "hello");
    failures.push(new ApiError(404, "not_found"));
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "next")).toEqual({
      ok: false,
      error: "unknown_message",
    });
    failures.push(new TypeError("Network unavailable"));
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "next")).toEqual({
      ok: false,
      error: "server_unavailable",
    });
    failures.push(new ApiError(500, "internal_error"));
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "next")).toEqual({
      ok: false,
      error: "server_unavailable",
    });
    failures.push(new ApiError(400, "invalid_request"));
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "next")).toEqual({
      ok: false,
      error: "send_failed",
    });
    expect(chatOf(f, bobId)!.messages).toHaveLength(1);
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      text: "hello",
      rev: 0,
      createdAt: mine.createdAt,
    });
    expect(chatOf(f, bobId)!.messages[0]!.edited).toBeUndefined();
    /* The row was erased elsewhere: the answer 409 leaves only the stub. */
    failures.push(new ApiError(409, "message_deleted"));
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "next")).toEqual({
      ok: false,
      error: "message_deleted",
    });
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      text: "",
      deleted: true,
    });
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "again")).toEqual(
      {
        ok: false,
        error: "not_editable",
      },
    );
    f.controller.stop();
  });

  it("refuses a second edit while the first request is in flight", async () => {
    let started = false;
    let release: (() => void) | undefined;
    const f = await connected({
      updateMessage: () => {
        started = true;
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });
    await f.controller.openChat(bobId);
    const mine = await sendFromAlice(f, bobId, "hello");
    const first = f.controller.sendEdit(bobId, mine.replayId!, "one");
    await waitFor(() => started);
    expect(await f.controller.sendEdit(bobId, mine.replayId!, "two")).toEqual({
      ok: false,
      error: "edit_pending",
    });
    release!();
    expect(await first).toEqual({ ok: true });
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("one");
    expect(chatOf(f, bobId)!.messages[0]!.rev).toBe(1);
    f.controller.stop();
  });

  it("holds the row while the peer key is still loading", async () => {
    let hold = false;
    let releaseKeys: (() => void) | undefined;
    const puts: string[] = [];
    const target = newReplayMessageId();
    const clientMsgId = "31".repeat(16);
    const f = makeController({
      initialSession: session("token-a"),
      userKeys: async () => {
        if (hold) {
          await new Promise<void>((resolve) => {
            releaseKeys = resolve;
          });
        }
        return userKeys(bob);
      },
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          historyRow({
            rowId: "row-1",
            seq: "1",
            clientMsgId,
            text: "original",
            target,
          }),
        ],
      }),
      updateMessage: async (id) => {
        puts.push(id);
      },
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);

    /* The peer key is no longer cached, so the edit has to fetch it again. */
    dropCachedPeerKey(f, bobId);
    hold = true;
    const first = f.controller.sendEdit(bobId, target, "one");
    expect(await f.controller.sendEdit(bobId, target, "two")).toEqual({
      ok: false,
      error: "edit_pending",
    });
    await waitFor(() => releaseKeys !== undefined);
    releaseKeys!();
    expect(await first).toEqual({ ok: true });
    expect(puts).toEqual(["row-1"]);
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("one");
    /* The same row is free again once the request is over. */
    expect(await f.controller.sendEdit(bobId, target, "three")).toEqual({
      ok: true,
    });
    expect(puts).toHaveLength(2);
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("three");
    f.controller.stop();
  });

  it("frees the row when the peer key request fails", async () => {
    let hold = false;
    const puts: string[] = [];
    const target = newReplayMessageId();
    const clientMsgId = "32".repeat(16);
    const f = makeController({
      initialSession: session("token-a"),
      userKeys: async () => {
        if (hold) throw new TypeError("Network unavailable");
        return userKeys(bob);
      },
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          historyRow({
            rowId: "row-1",
            seq: "1",
            clientMsgId,
            text: "original",
            target,
          }),
        ],
      }),
      updateMessage: async (id) => {
        puts.push(id);
      },
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);

    /* The peer key is no longer cached, so the edit has to fetch it again. */
    dropCachedPeerKey(f, bobId);
    hold = true;
    expect(await f.controller.sendEdit(bobId, target, "one")).toEqual({
      ok: false,
      error: "server_unavailable",
    });
    expect(puts).toEqual([]);
    /* The failed attempt left nothing in flight. */
    hold = false;
    expect(await f.controller.sendEdit(bobId, target, "two")).toEqual({
      ok: true,
    });
    expect(puts).toEqual(["row-1"]);
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("two");
    f.controller.stop();
  });

  it("ignores an update of a legacy row without a replay id", async () => {
    const target = newReplayMessageId();
    const f = makeController({
      keys: bob,
      userId: bobId,
      initialSession: { ...session("token-b"), userId: bobId },
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!, bobId);
    await f.controller.openChat(aliceId);
    /* A v1 frame has no inner id, so the row cannot be matched by an edit. */
    f.sockets[0]!.frame({
      type: "message",
      id: "legacy-row",
      from: aliceId,
      seq: "1",
      ciphertext:
        "AQICAgICAgICAgICAgICAgICAgICAgICAgeF2KPOnZtjgFOw3w6S1atAt23V1Swl41qiLEmNa16oSRlJ546e4gHvOOIaDBqDcVAtlbJhAb5xyeG/3VW7Ggo/Wf0N7IQQ5x1TZRM=",
      createdAt: rowTime(500),
    });
    const peerTextToBob = (text: string, messageId: string, rev?: number) =>
      encryptTextMessage({
        senderEncryptionPrivateKey: alice.encryption.privateKey,
        recipientEncryptionPublicKey: bob.encryption.publicKey,
        senderId: aliceId,
        recipientId: bobId,
        text,
        sentAt,
        messageId,
        ...(rev === undefined ? {} : { rev }),
      });
    deliver(f, {
      id: "v2-row",
      seq: "2",
      ciphertext: peerTextToBob("versioned text", target),
      from: aliceId,
    });
    const rowOf = (rowId: string) =>
      chatOf(f, aliceId)!.messages.find((message) => message.id === rowId)!;
    await waitFor(
      () =>
        chatOf(f, aliceId)?.messages.length === 2 &&
        rowOf("legacy-row").text === "Тест vector 👋",
    );
    expect(rowOf("legacy-row").replayId).toBeUndefined();

    update(f, {
      id: "legacy-row",
      from: aliceId,
      to: bobId,
      seq: "1",
      changeSeq: "3",
      payload: peerTextToBob("legacy edit", target, 1),
    });
    await settle();
    expect(rowOf("legacy-row").text).toBe("Тест vector 👋");
    /* The same frame still applies to a row that has a replay id. */
    update(f, {
      id: "v2-row",
      from: aliceId,
      to: bobId,
      seq: "2",
      changeSeq: "4",
      payload: peerTextToBob("versioned edit", target, 1),
    });
    await waitFor(() => rowOf("v2-row").text === "versioned edit");
    f.controller.stop();
  });

  it("ignores an update the chat was cleared past", async () => {
    const target = newReplayMessageId();
    const f = await connected();
    await f.controller.openChat(bobId);
    deliver(f, {
      id: "row-1",
      seq: "10",
      ciphertext: peerText(target, "original"),
    });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    /* The row stays loaded, but the conversation was cleared up to seq 10. */
    const internals = f.controller as unknown as {
      clearedBeforeSeqs: Map<string, string>;
    };
    internals.clearedBeforeSeqs.set(bobId, "10");

    update(f, {
      id: "row-1",
      from: bobId,
      to: aliceId,
      seq: "10",
      changeSeq: "11",
      payload: peerText(target, "late edit", 1),
    });
    await settle();
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("original");
    /* A row above the clear threshold still takes its update. */
    update(f, {
      id: "row-1",
      from: bobId,
      to: aliceId,
      seq: "11",
      changeSeq: "12",
      payload: peerText(target, "new edit", 1),
    });
    await waitFor(() => chatOf(f, bobId)!.messages[0]!.text === "new edit");
    f.controller.stop();
  });

  it("applies a peer update without a bubble, unread or reorder", async () => {
    const target = newReplayMessageId();
    const replyTo = {
      id: newReplayMessageId(),
      author: "self" as const,
      preview: "quoted peer text",
    };
    const f = await connected();
    await f.controller.openChat(charlieId);
    deliver(f, {
      id: "row-1",
      seq: "1",
      ciphertext: peerText(target, "original"),
    });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    expect(chatOf(f, bobId)!.unreadCount).toBe(1);
    const order = f.controller.getSnapshot().chats.map((chat) => chat.peerId);
    const createdAt = chatOf(f, bobId)!.messages[0]!.createdAt;
    const edited = {
      id: "row-1",
      from: bobId,
      to: aliceId,
      seq: "1",
      changeSeq: "9",
      payload: peerText(target, "edited text", 1, replyTo),
    };
    update(f, edited);
    await waitFor(() => chatOf(f, bobId)?.messages[0]?.text === "edited text");
    expect(chatOf(f, bobId)!.messages).toHaveLength(1);
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      id: "row-1",
      seq: "1",
      text: "edited text",
      rev: 1,
      edited: true,
      createdAt,
      replyTo,
    });
    expect(chatOf(f, bobId)!.unreadCount).toBe(1);
    expect(f.controller.getSnapshot().chats.map((chat) => chat.peerId)).toEqual(
      order,
    );
    /* The same frame again is harmless. */
    update(f, { ...edited, changeSeq: "10" });
    await settle();
    expect(chatOf(f, bobId)!.messages).toHaveLength(1);
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("edited text");
    f.controller.stop();
  });

  it("applies your own update from the sender copy", async () => {
    const f = await connected({ updateMessage: async () => undefined });
    await f.controller.openChat(bobId);
    const mine = await sendFromAlice(f, bobId, "mine");
    update(f, {
      id: "row-1",
      from: aliceId,
      to: bobId,
      seq: "1",
      changeSeq: "5",
      payload: ownCopy({
        clientMsgId: mine.clientMsgId!,
        target: mine.replayId!,
        text: "my edit",
        rev: 2,
      }),
    });
    await waitFor(() => chatOf(f, bobId)?.messages[0]?.text === "my edit");
    expect(chatOf(f, bobId)!.messages).toHaveLength(1);
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      text: "my edit",
      rev: 2,
      edited: true,
      direction: "out",
      status: "sent",
      createdAt: mine.createdAt,
    });
    f.controller.stop();
  });

  it("applies an update in saved messages", async () => {
    const f = await connected({ updateMessage: async () => undefined });
    await f.controller.openChat(aliceId);
    const note = await sendFromAlice(f, aliceId, "note");
    update(f, {
      id: "row-1",
      from: aliceId,
      to: aliceId,
      seq: "1",
      changeSeq: "6",
      payload: ownCopy({
        clientMsgId: note.clientMsgId!,
        peerId: aliceId,
        target: note.replayId!,
        text: "note edited",
        rev: 1,
      }),
    });
    await waitFor(
      () => chatOf(f, aliceId)?.messages[0]?.text === "note edited",
    );
    expect(chatOf(f, aliceId)!.messages).toHaveLength(1);
    expect(chatOf(f, aliceId)!.unreadCount).toBe(0);
    expect(chatOf(f, aliceId)!.messages[0]).toMatchObject({
      text: "note edited",
      rev: 1,
      edited: true,
      direction: "out",
    });
    f.controller.stop();
  });

  it("ignores updates for unknown rows and foreign chats", async () => {
    const target = newReplayMessageId();
    const f = await connected();
    await f.controller.openChat(bobId);
    deliver(f, {
      id: "row-1",
      seq: "1",
      ciphertext: peerText(target, "original"),
    });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    /* No such row in the chat. */
    update(f, {
      id: "row-404",
      from: bobId,
      to: aliceId,
      seq: "5",
      changeSeq: "5",
      payload: peerText(target, "hijacked", 1),
    });
    await settle();
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("original");
    /* Neither side of the frame is this user. */
    update(f, {
      id: "row-1",
      from: charlieId,
      to: bobId,
      seq: "1",
      changeSeq: "6",
      payload: peerText(target, "foreign", 1),
    });
    await settle();
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("original");
    /* Every field of the frame must be a string. */
    f.sockets[0]!.frame({
      type: "message_updated",
      id: "row-1",
      from: bobId,
      to: aliceId,
      seq: 1,
      changeSeq: "7",
      payload: peerText(target, "typed", 1),
    });
    await settle();
    expect(chatOf(f, bobId)!.messages).toHaveLength(1);
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("original");
    expect(chatOf(f, bobId)!.messages[0]!.rev).toBe(0);
    f.controller.stop();
  });

  it("ignores an update whose inner id, revision or type does not match", async () => {
    const target = newReplayMessageId();
    const f = await connected();
    await f.controller.openChat(bobId);
    deliver(f, {
      id: "row-1",
      seq: "1",
      ciphertext: peerText(target, "original"),
    });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    const send = (payload: string) =>
      update(f, {
        id: "row-1",
        from: bobId,
        to: aliceId,
        seq: "1",
        changeSeq: "8",
        payload,
      });
    /* Another message inside the ciphertext. */
    send(peerText(newReplayMessageId(), "wrong id", 1));
    await settle();
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("original");
    /* A legacy non-text type cannot replace the row's current revision. */
    send(legacyNonTextCiphertexts.delete_request);
    await settle();
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("original");
    /* Broken base64 must not even produce a placeholder. */
    send("AAAA");
    await settle();
    expect(chatOf(f, bobId)!.messages).toHaveLength(1);
    expect(chatOf(f, bobId)!.messages[0]!.decryptFailed).toBeUndefined();
    /* The first real revision wins; older and equal ones are ignored. */
    send(peerText(target, "revision one", 1));
    await waitFor(() => chatOf(f, bobId)?.messages[0]?.text === "revision one");
    send(peerText(target, "stale revision", 1));
    await settle();
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("revision one");
    send(peerText(target, "no revision"));
    await settle();
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("revision one");
    expect(chatOf(f, bobId)!.messages[0]!.rev).toBe(1);
    f.controller.stop();
  });

  it("marks a live frame and a history row with a revision as edited", async () => {
    const liveTarget = newReplayMessageId();
    const historyTarget = newReplayMessageId();
    const clientMsgId = "12".repeat(16);
    const f = makeController({
      initialSession: session("token-a"),
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          {
            id: "row-9",
            seq: "9",
            direction: "out" as const,
            clientMsgId,
            payload: encryptHistoryEntry({
              historyKey: alice.historyKey,
              clientMsgId,
              peerId: bobId,
              senderId: aliceId,
              messageId: historyTarget,
              text: "edited in history",
              sentAt,
              rev: 3,
            }),
            createdAt: rowTime(),
            deliveredAt: null,
          },
        ],
      }),
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    await waitFor(
      () => chatOf(f, bobId)?.messages[0]?.text === "edited in history",
    );
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      rev: 3,
      edited: true,
      sentAt,
    });
    deliver(f, {
      id: "row-10",
      seq: "10",
      ciphertext: peerText(liveTarget, "edited live", 2),
    });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 2);
    expect(chatOf(f, bobId)!.messages[1]).toMatchObject({
      text: "edited live",
      rev: 2,
      edited: true,
    });
    f.controller.stop();
  });

  it("keeps a newer revision when a page with an older one is merged", () => {
    const edited: ChatMessage = {
      id: "row-1",
      seq: "1",
      text: "edited",
      createdAt: rowTime(),
      direction: "out",
      rev: 2,
      edited: true,
      sentAt,
      replayId: "target",
      replayAuthor: aliceId,
      arrivalOrder: 1,
    };
    const page: ChatMessage = {
      id: "row-1",
      seq: "1",
      text: "original",
      createdAt: rowTime(),
      direction: "out",
      rev: 0,
      sentAt,
      replayId: "target",
      replayAuthor: aliceId,
      arrivalOrder: 2,
    };
    expect(mergeMessages([edited], [page])[0]).toMatchObject({
      text: "edited",
      rev: 2,
      edited: true,
    });
    expect(mergeMessages([page], [edited])[0]).toMatchObject({
      text: "edited",
      rev: 2,
      edited: true,
    });
  });

  it("silently skips legacy edit and delete protocol messages", async () => {
    const f = await connected();
    await f.controller.openChat(bobId);
    for (const [index, ciphertext] of Object.values(
      legacyNonTextCiphertexts,
    ).entries()) {
      f.sockets[0]!.frame({
        type: "message",
        id: `legacy-row-${index}`,
        from: bobId,
        seq: String(index + 1),
        ciphertext,
        createdAt: rowTime(index * 500),
      });
    }
    await settle();
    expect(chatOf(f, bobId)?.messages).toEqual([]);
    expect(
      chatOf(f, bobId)?.messages.some((message) => message.decryptFailed),
    ).toBe(false);
    f.controller.stop();
  });

  it("skips legacy protocol entries in history next to ordinary text", async () => {
    const messages = Object.entries(legacyProtocolRows).map(
      ([type, entry], index) => ({
        id: `legacy-history-${type}`,
        seq: String(index + 1),
        direction: "out" as const,
        clientMsgId: entry.clientMsgId,
        payload: entry.senderCopy,
        createdAt: rowTime(index),
        deliveredAt: null,
      }),
    );
    const clientMsgId = "44444444444444444444444444444444";
    messages.push({
      id: "ordinary-history",
      seq: "4",
      direction: "out",
      clientMsgId,
      payload: encryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId,
        peerId: bobId,
        senderId: aliceId,
        text: "ordinary text",
        sentAt,
      }),
      createdAt: rowTime(4),
      deliveredAt: null,
    });
    const f = makeController({
      initialSession: session("token-a"),
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages,
      }),
    });

    await f.controller.openChat(bobId);
    await waitFor(() => chatOf(f, bobId)?.historyLoaded === true);

    const history = chatOf(f, bobId)!.messages;
    expect(history.map((message) => message.text)).toEqual(["ordinary text"]);
    expect(history.some((message) => message.decryptFailed)).toBe(false);
    f.controller.stop();
  });

  it("removes legacy protocol frames from the outbox without sending them", async () => {
    vi.stubGlobal("window", {});
    const frames = Object.values(legacyProtocolRows).map((entry) => ({
      type: "send" as const,
      clientMsgId: entry.clientMsgId,
      to: bobId,
      ciphertext: entry.ciphertext,
      senderCopy: entry.senderCopy,
    }));
    let queuedFrames = frames;
    const removed: string[] = [];
    const f = await connected({
      getConversations: async () => ({ conversations: [] }),
      getContacts: async () => ({ version: "0", blob: null }),
      outbox: {
        list: async () => queuedFrames,
        put: async () => undefined,
        remove: async (_userId, clientMsgId) => {
          removed.push(clientMsgId);
          queuedFrames = queuedFrames.filter(
            (frame) => frame.clientMsgId !== clientMsgId,
          );
        },
        clear: async () => undefined,
      },
    });

    await waitFor(() => removed.length === frames.length);

    expect(removed.sort()).toEqual(
      frames.map((frame) => frame.clientMsgId).sort(),
    );
    expect(
      f.sockets[0]!.decoded().filter((frame) => frame.type === "send"),
    ).toEqual([]);
    expect(chatOf(f, bobId)?.messages ?? []).toEqual([]);
    f.controller.stop();
  });

  it("reads changed rows above the known number minus a reserve of one hundred", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const requests: string[] = [];
    const target = newReplayMessageId();
    const clientMsgId = "16".repeat(16);
    let lastChangeSeq = "300";
    const page = (payload: string, changeSeq: string | null) => ({
      hasMore: false,
      peerReadUpToSeq: null,
      messages: [
        {
          id: "row-1",
          seq: "1",
          direction: "out" as const,
          clientMsgId,
          payload,
          createdAt: rowTime(),
          deliveredAt: null,
          changeSeq,
        },
      ],
    });
    const f = makeController({
      initialSession: session("token-a"),
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "1",
            lastCreatedAt: future(),
            lastChangeSeq,
          },
        ],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () =>
        page(
          encryptHistoryEntry({
            historyKey: alice.historyKey,
            clientMsgId,
            peerId: bobId,
            senderId: aliceId,
            messageId: target,
            text: "original",
            sentAt,
          }),
          null,
        ),
      getHistoryChangedAfter: async (_peerId, _token, after) => {
        requests.push(after);
        return page(
          encryptHistoryEntry({
            historyKey: alice.historyKey,
            clientMsgId,
            peerId: bobId,
            senderId: aliceId,
            messageId: target,
            text: "edited later",
            sentAt,
            rev: 1,
          }),
          "350",
        );
      },
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await f.controller.openChat(bobId);
    await f.controller.loadHistory(bobId);
    expect(chatOf(f, bobId)?.messages[0]?.text).toBe("original");
    /* The reconnect reports a newer change number, so the row is read again. */
    lastChangeSeq = "350";
    await reconnect(f);
    await vi.waitFor(() => expect(requests).toEqual(["200"]));
    expect(chatOf(f, bobId)?.messages[0]?.text).toBe("edited later");
    expect(chatOf(f, bobId)?.messages[0]?.rev).toBe(1);
    /* Nothing is left to read: the next connection asks for nothing. */
    await reconnect(f);
    expect(requests).toEqual(["200"]);
    f.controller.stop();
  });

  it("still catches up when an accepted live edit matches the delayed list number", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const requests: string[] = [];
    const row1Target = newReplayMessageId();
    const row2Target = newReplayMessageId();
    const row1ClientId = "31".repeat(16);
    const row2ClientId = "32".repeat(16);
    let listNumber = "300";
    type ListResult = {
      conversations: Array<{
        peerId: string;
        lastSeq: string;
        lastCreatedAt: string;
        lastChangeSeq: string;
      }>;
    };
    let resolveList!: (value: ListResult) => void;
    let listStarted!: () => void;
    const delayedListStarted = new Promise<void>((resolve) => {
      listStarted = resolve;
    });
    const delayedList = new Promise<ListResult>((resolve) => {
      resolveList = resolve;
    });
    const historyRow = (
      id: string,
      seq: string,
      clientMsgId: string,
      target: string,
      text: string,
      rev?: number,
    ) => ({
      id,
      seq,
      direction: "out" as const,
      clientMsgId,
      payload: encryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId,
        peerId: bobId,
        senderId: aliceId,
        messageId: target,
        text,
        sentAt,
        ...(rev === undefined ? {} : { rev }),
      }),
      createdAt: rowTime(),
      deliveredAt: null,
    });
    const f = makeController({
      initialSession: session("token-a"),
      outbox: emptyOutbox,
      getConversations: async () => {
        if (listNumber !== "300") {
          listStarted();
          return delayedList;
        }
        return {
          conversations: [
            {
              peerId: bobId,
              lastSeq: "2",
              lastCreatedAt: future(),
              lastChangeSeq: listNumber,
            },
          ],
        };
      },
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          historyRow("row-1", "1", row1ClientId, row1Target, "first"),
          historyRow("row-2", "2", row2ClientId, row2Target, "second"),
        ],
      }),
      getHistoryChangedAfter: async (_peerId, _token, after) => {
        requests.push(after);
        return {
          hasMore: false,
          peerReadUpToSeq: null,
          messages: [
            {
              ...historyRow(
                "row-1",
                "1",
                row1ClientId,
                row1Target,
                "offline edit",
                1,
              ),
              changeSeq: "350",
            },
          ],
        };
      },
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await f.controller.openChat(bobId);
    await f.controller.loadHistory(bobId);
    expect(chatOf(f, bobId)?.messages.map((message) => message.text)).toEqual([
      "first",
      "second",
    ]);

    listNumber = "350";
    await reconnect(f);
    await delayedListStarted;
    f.sockets.at(-1)!.frame({
      type: "message_updated",
      id: "row-2",
      from: aliceId,
      to: bobId,
      seq: "2",
      changeSeq: "350",
      payload: historyRow(
        "row-2",
        "2",
        row2ClientId,
        row2Target,
        "live edit",
        1,
      ).payload,
    });
    await vi.waitFor(() =>
      expect(chatOf(f, bobId)?.messages[1]?.text).toBe("live edit"),
    );
    resolveList({
      conversations: [
        {
          peerId: bobId,
          lastSeq: "2",
          lastCreatedAt: future(),
          lastChangeSeq: "350",
        },
      ],
    });
    await vi.waitFor(() => expect(requests).toEqual(["200"]));
    expect(chatOf(f, bobId)?.messages[0]?.text).toBe("offline edit");
    f.controller.stop();
  });

  it("retries a failed catch-up after a larger accepted live edit", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const requests: string[] = [];
    const row1Target = newReplayMessageId();
    const row2Target = newReplayMessageId();
    const row1ClientId = "33".repeat(16);
    const row2ClientId = "34".repeat(16);
    let listNumber = "300";
    let failures = 1;
    const row = (
      id: string,
      seq: string,
      clientMsgId: string,
      target: string,
      text: string,
      rev?: number,
    ) => ({
      id,
      seq,
      direction: "out" as const,
      clientMsgId,
      payload: encryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId,
        peerId: bobId,
        senderId: aliceId,
        messageId: target,
        text,
        sentAt,
        ...(rev === undefined ? {} : { rev }),
      }),
      createdAt: rowTime(),
      deliveredAt: null,
    });
    const f = makeController({
      initialSession: session("token-a"),
      outbox: emptyOutbox,
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "2",
            lastCreatedAt: future(),
            lastChangeSeq: listNumber,
          },
        ],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          row("row-1", "1", row1ClientId, row1Target, "first"),
          row("row-2", "2", row2ClientId, row2Target, "second"),
        ],
      }),
      getHistoryChangedAfter: async (_peerId, _token, after) => {
        requests.push(after);
        if (failures-- > 0) throw new TypeError("Network unavailable");
        return {
          hasMore: false,
          peerReadUpToSeq: null,
          messages: [
            {
              ...row("row-1", "1", row1ClientId, row1Target, "offline edit", 1),
              changeSeq: "400",
            },
          ],
        };
      },
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await f.controller.openChat(bobId);
    await f.controller.loadHistory(bobId);

    listNumber = "350";
    await reconnect(f);
    await vi.waitFor(() => expect(requests).toEqual(["200"]));
    f.sockets.at(-1)!.frame({
      type: "message_updated",
      id: "row-2",
      from: aliceId,
      to: bobId,
      seq: "2",
      changeSeq: "400",
      payload: row("row-2", "2", row2ClientId, row2Target, "live edit", 1)
        .payload,
    });
    await vi.waitFor(() =>
      expect(chatOf(f, bobId)?.messages[1]?.text).toBe("live edit"),
    );
    listNumber = "400";
    await reconnect(f);
    await vi.waitFor(() => expect(requests).toEqual(["200", "200"]));
    expect(chatOf(f, bobId)?.messages[0]?.text).toBe("offline edit");
    f.controller.stop();
  });

  it("starts another catch-up pass when the list advances during changedAfter", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const requests: string[] = [];
    const target = newReplayMessageId();
    const clientMsgId = "35".repeat(16);
    let listNumber = "300";
    let resolveFirst!: (page: {
      hasMore: boolean;
      peerReadUpToSeq: null;
      messages: Array<ReturnType<typeof changedRow>>;
    }) => void;
    let firstStarted!: () => void;
    const firstRequestStarted = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const changedRow = (changeSeq: string, rev = 1) => ({
      id: "row-1",
      seq: "1",
      direction: "out" as const,
      clientMsgId,
      payload: encryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId,
        peerId: bobId,
        senderId: aliceId,
        messageId: target,
        text: `edit ${rev}`,
        sentAt,
        rev,
      }),
      createdAt: rowTime(),
      deliveredAt: null,
      changeSeq,
    });
    const f = makeController({
      initialSession: session("token-a"),
      outbox: emptyOutbox,
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "1",
            lastCreatedAt: future(),
            lastChangeSeq: listNumber,
          },
        ],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          historyRow({
            rowId: "row-1",
            seq: "1",
            clientMsgId,
            target,
            text: "original",
          }),
        ],
      }),
      getHistoryChangedAfter: async (_peerId, _token, after) => {
        requests.push(after);
        if (requests.length === 1) {
          firstStarted();
          return new Promise((resolve) => {
            resolveFirst = resolve;
          });
        }
        return {
          hasMore: false,
          peerReadUpToSeq: null,
          messages: [changedRow("400", 2)],
        };
      },
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await f.controller.openChat(bobId);
    await f.controller.loadHistory(bobId);
    listNumber = "350";
    await reconnect(f);
    await firstRequestStarted;
    listNumber = "400";
    await reconnect(f);
    resolveFirst({
      hasMore: false,
      peerReadUpToSeq: null,
      messages: [changedRow("350")],
    });
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests).toEqual(["200", "250"]);
    expect(chatOf(f, bobId)?.messages[0]?.text).toBe("edit 2");
    f.controller.stop();
  });

  it("uses the list number captured before the first history page request", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const requests: string[] = [];
    const target = newReplayMessageId();
    const clientMsgId = "36".repeat(16);
    let listNumber = "300";
    let resolveHistory!: (page: {
      hasMore: boolean;
      peerReadUpToSeq: null;
      messages: ReturnType<typeof historyRow>[];
    }) => void;
    let historyStarted!: () => void;
    const firstHistoryStarted = new Promise<void>((resolve) => {
      historyStarted = resolve;
    });
    const f = makeController({
      initialSession: session("token-a"),
      outbox: emptyOutbox,
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "1",
            lastCreatedAt: future(),
            lastChangeSeq: listNumber,
          },
        ],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => {
        historyStarted();
        return new Promise((resolve) => {
          resolveHistory = resolve;
        });
      },
      getHistoryChangedAfter: async (_peerId, _token, after) => {
        requests.push(after);
        return { hasMore: false, peerReadUpToSeq: null, messages: [] };
      },
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await f.controller.openChat(bobId);
    const loading = f.controller.loadHistory(bobId);
    await firstHistoryStarted;
    listNumber = "350";
    await reconnect(f);
    resolveHistory({
      hasMore: false,
      peerReadUpToSeq: null,
      messages: [
        historyRow({
          rowId: "row-1",
          seq: "1",
          clientMsgId,
          target,
          text: "original",
        }),
      ],
    });
    await loading;
    await vi.waitFor(() => expect(requests).toEqual(["200"]));
    f.controller.stop();
  });

  it("shows an offline edit after opening history for a live row", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    let conversationCalls = 0;
    let historyCalls = 0;
    let historyBefore: string | undefined;
    const changedAfter: string[] = [];
    const target = newReplayMessageId();
    const clientMsgId = "37".repeat(16);
    const f = makeController({
      initialSession: session("token-a"),
      outbox: emptyOutbox,
      getConversations: async () => {
        conversationCalls++;
        return {
          conversations:
            conversationCalls === 1
              ? []
              : [
                  {
                    peerId: bobId,
                    lastSeq: "1",
                    lastCreatedAt: future(),
                    lastChangeSeq: "350",
                  },
                ],
        };
      },
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async (_peerId, _token, before) => {
        historyCalls++;
        historyBefore = before;
        return { hasMore: false, peerReadUpToSeq: null, messages: [] };
      },
      getHistoryChangedAfter: async (_peerId, _token, after) => {
        changedAfter.push(after);
        return {
          hasMore: false,
          peerReadUpToSeq: null,
          messages: [
            {
              id: "row-1",
              seq: "1",
              direction: "in" as const,
              clientMsgId,
              payload: peerText(target, "edited while offline", 1),
              createdAt: rowTime(),
              deliveredAt: null,
              changeSeq: "350",
            },
          ],
        };
      },
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    deliver(f, {
      id: "row-1",
      seq: "1",
      ciphertext: peerText(target, "original"),
    });
    await vi.waitFor(() =>
      expect(chatOf(f, bobId)?.messages[0]?.text).toBe("original"),
    );
    expect(chatOf(f, bobId)?.historyLoaded).toBeUndefined();
    expect(conversationCalls).toBe(1);
    expect(historyCalls).toBe(0);

    await reconnect(f);
    await vi.waitFor(() => expect(conversationCalls).toBe(2));
    expect(historyCalls).toBe(0);
    expect(chatOf(f, bobId)?.historyLoaded).toBeUndefined();

    await f.controller.openChat(bobId);
    await vi.waitFor(() =>
      expect(chatOf(f, bobId)?.messages[0]?.text).toBe("edited while offline"),
    );
    expect(historyCalls).toBe(1);
    expect(historyBefore).toBe("1");
    expect(changedAfter).toEqual(["0"]);
    f.controller.stop();
  });

  it("pages changed rows by hasMore and advances the known number", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const requests: string[] = [];
    const target = newReplayMessageId();
    const clientMsgId = "17".repeat(16);
    let lastChangeSeq = "250";
    const row = (payload: string, changeSeq: string) => ({
      id: "row-1",
      seq: "1",
      direction: "out" as const,
      clientMsgId,
      payload,
      createdAt: rowTime(),
      deliveredAt: null,
      changeSeq,
    });
    const copy = (text: string, rev: number) =>
      encryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId,
        peerId: bobId,
        senderId: aliceId,
        messageId: target,
        text,
        sentAt,
        rev,
      });
    const f = makeController({
      initialSession: session("token-a"),
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "1",
            lastCreatedAt: future(),
            lastChangeSeq,
          },
        ],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          row(
            encryptHistoryEntry({
              historyKey: alice.historyKey,
              clientMsgId,
              peerId: bobId,
              senderId: aliceId,
              messageId: target,
              text: "original",
              sentAt,
            }),
            "0",
          ),
        ],
      }),
      getHistoryChangedAfter: async (_peerId, _token, after) => {
        requests.push(after);
        return after === "150"
          ? {
              hasMore: true,
              peerReadUpToSeq: null,
              messages: [row(copy("first edit", 1), "160")],
            }
          : {
              hasMore: false,
              peerReadUpToSeq: null,
              messages: [row(copy("second edit", 2), "300")],
            };
      },
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await f.controller.openChat(bobId);
    await f.controller.loadHistory(bobId);
    lastChangeSeq = "300";
    await reconnect(f);
    await vi.waitFor(() => expect(requests).toEqual(["150", "160"]));
    expect(chatOf(f, bobId)?.messages[0]?.text).toBe("second edit");
    expect(chatOf(f, bobId)?.messages[0]?.rev).toBe(2);
    /* The known number was raised to the server value, so nothing is left. */
    await reconnect(f);
    expect(requests).toEqual(["150", "160"]);
    f.controller.stop();
  });

  it("does not poll chats whose history is not loaded", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const requests: string[] = [];
    const f = makeController({
      initialSession: session("token-a"),
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "1",
            lastCreatedAt: future(),
            lastChangeSeq: "50",
          },
        ],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => {
        throw new Error("offline");
      },
      getHistoryChangedAfter: async (_peerId, _token, after) => {
        requests.push(after);
        return { hasMore: false, peerReadUpToSeq: null, messages: [] };
      },
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    expect(chatOf(f, bobId)?.historyLoaded).toBeUndefined();
    await reconnect(f);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toEqual([]);
    f.controller.stop();
  });

  it("keeps the known change number when the catch-up request fails", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const requests: string[] = [];
    const target = newReplayMessageId();
    const clientMsgId = "18".repeat(16);
    let lastChangeSeq = "300";
    const f = makeController({
      initialSession: session("token-a"),
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "1",
            lastCreatedAt: future(),
            lastChangeSeq,
          },
        ],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          {
            id: "row-1",
            seq: "1",
            direction: "out" as const,
            clientMsgId,
            payload: encryptHistoryEntry({
              historyKey: alice.historyKey,
              clientMsgId,
              peerId: bobId,
              senderId: aliceId,
              messageId: target,
              text: "original",
              sentAt,
            }),
            createdAt: rowTime(),
            deliveredAt: null,
          },
        ],
      }),
      getHistoryChangedAfter: async (_peerId, _token, after) => {
        requests.push(after);
        throw new TypeError("Network unavailable");
      },
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await f.controller.openChat(bobId);
    await f.controller.loadHistory(bobId);
    /* The list reports a newer change number, so a catch-up is due. */
    lastChangeSeq = "350";
    await reconnect(f);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toBe("200");
    /* The failure keeps the known number, so the cursor stays the same. */
    await reconnect(f);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests).toEqual(["200", "200"]);
    expect(chatOf(f, bobId)?.messages[0]?.text).toBe("original");
    f.controller.stop();
  });
});

describe("ChatController deletes own messages", () => {
  const sentAt = 1_700_000_000_000;
  const rowTime = (offset = 0) => new Date(sentAt + offset).toISOString();
  const peerText = (target: string, text: string, rev?: number) =>
    encryptTextMessage({
      senderEncryptionPrivateKey: bob.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: bobId,
      recipientId: aliceId,
      text,
      sentAt,
      messageId: target,
      ...(rev === undefined ? {} : { rev }),
    });
  const chatOf = (f: { controller: ChatController }, peerId: string) =>
    f.controller.getSnapshot().chats.find((chat) => chat.peerId === peerId);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const connected = async (
    options: Parameters<typeof makeController>[0] = {},
  ) => {
    const f = makeController({
      initialSession: session("token-a"),
      ...options,
    });
    f.controller.start();
    await waitFor(() => f.sockets.length === 1);
    await authenticate(f.sockets[0]!);
    return f;
  };
  const deliver = (
    f: { sockets: TestSocket[] },
    row: { id: string; seq: string; ciphertext: string; from?: string },
  ) =>
    f.sockets[0]!.frame({
      type: "message",
      id: row.id,
      from: row.from ?? bobId,
      seq: row.seq,
      ciphertext: row.ciphertext,
      createdAt: rowTime(Number(row.seq) * 500),
    });
  const erasedFrame = (
    f: { sockets: TestSocket[] },
    row: {
      id: string;
      from: string;
      to: string;
      seq: string;
      changeSeq: string;
    },
  ) => f.sockets[0]!.frame({ type: "message_deleted", ...row });
  const messagesErasedFrame = (
    f: { sockets: TestSocket[] },
    row: {
      from: string;
      to: string;
      upToSeq: string;
      changeSeq: string;
    },
  ) => f.sockets[0]!.frame({ type: "messages_erased", ...row });
  /* Sends your own text and lets the server confirm the row and its sequence. */
  const sendFromAlice = async (
    f: { controller: ChatController; sockets: TestSocket[] },
    peerId: string,
    text: string,
    row: { id: string; seq: string },
  ) => {
    await f.controller.sendText(text);
    const pending = chatOf(f, peerId)!.messages.at(-1)!;
    f.sockets[0]!.frame({
      type: "sent",
      clientMsgId: pending.clientMsgId!,
      id: row.id,
      seq: row.seq,
      createdAt: rowTime(Number(row.seq) * 500),
    });
    await waitFor(
      () =>
        chatOf(f, peerId)!.messages.find(
          (message) => message.clientMsgId === pending.clientMsgId,
        )?.status === "sent",
    );
    return chatOf(f, peerId)!.messages.find(
      (message) => message.clientMsgId === pending.clientMsgId,
    )!;
  };

  it("deletes a chat only after the server erase succeeds", async () => {
    const calls: Array<{ peerId: string; token: string }> = [];
    const f = await connected({
      eraseConversation: async (peerId, token) => {
        calls.push({ peerId, token });
        return { erased: 1, clearedBeforeSeq: "1" };
      },
    });
    await f.controller.openChat(bobId);
    await sendFromAlice(f, bobId, "erase me", { id: "row-1", seq: "1" });

    expect(await f.controller.deleteChat(bobId)).toBe(true);
    expect(calls).toEqual([{ peerId: bobId, token: "token-a" }]);
    expect(chatOf(f, bobId)).toBeUndefined();
    expect(f.controller.getSnapshot().activePeer).toBe("");
    f.controller.stop();
  });

  it("keeps the chat unchanged when the server erase fails", async () => {
    const f = await connected({
      eraseConversation: async () => {
        throw new TypeError("offline");
      },
    });
    await f.controller.openChat(bobId);
    const sent = await sendFromAlice(f, bobId, "keep me", {
      id: "row-1",
      seq: "1",
    });
    const before = chatOf(f, bobId)?.messages;

    expect(await f.controller.deleteChat(bobId)).toBe(false);
    expect(chatOf(f, bobId)?.messages).toEqual(before);
    expect(chatOf(f, bobId)?.messages[0]).toEqual(sent);
    expect(f.controller.getSnapshot().error).toBe("delete_failed");
    f.controller.stop();
  });

  it("erases only incoming rows up to the peer boundary and adjusts unread", async () => {
    const f = await connected();
    await f.controller.openChat(bobId);
    await sendFromAlice(f, bobId, "my outgoing", { id: "out-3", seq: "3" });
    await f.controller.openChat(charlieId);
    deliver(f, {
      id: "in-1",
      seq: "1",
      ciphertext: peerText(newReplayMessageId(), "first incoming"),
    });
    deliver(f, {
      id: "in-2",
      seq: "2",
      ciphertext: peerText(newReplayMessageId(), "second incoming"),
    });
    deliver(f, {
      id: "in-4",
      seq: "4",
      ciphertext: peerText(newReplayMessageId(), "after boundary"),
    });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 4);
    expect(chatOf(f, bobId)?.unreadCount).toBe(3);

    messagesErasedFrame(f, {
      from: bobId,
      to: aliceId,
      upToSeq: "2",
      changeSeq: "20",
    });
    await waitFor(
      () =>
        chatOf(f, bobId)?.messages.filter((message) => message.deleted)
          .length === 2,
    );
    const messages = chatOf(f, bobId)!.messages;
    expect(messages.find((message) => message.id === "in-1")).toMatchObject({
      deleted: true,
    });
    expect(messages.find((message) => message.id === "in-2")).toMatchObject({
      deleted: true,
    });
    expect(messages.find((message) => message.id === "in-4")).toMatchObject({
      text: "after boundary",
    });
    expect(
      messages.find((message) => message.id === "in-4"),
    ).not.toHaveProperty("deleted");
    expect(messages.find((message) => message.id === "out-3")).toMatchObject({
      text: "my outgoing",
      direction: "out",
    });
    expect(
      messages.find((message) => message.id === "out-3"),
    ).not.toHaveProperty("deleted");
    expect(chatOf(f, bobId)?.unreadCount).toBe(1);
    f.controller.stop();
  });
  /* Marks the chat as cleared up to a sequence, keeping the loaded rows. */
  const clearedPast = (
    f: { controller: ChatController },
    peerId: string,
    seq: string,
  ) => {
    const internals = f.controller as unknown as {
      clearedBeforeSeqs: Map<string, string>;
    };
    internals.clearedBeforeSeqs.set(peerId, seq);
  };

  it("erases your own row by its server ID and keeps the neighbours", async () => {
    const removed: string[] = [];
    const f = await connected({
      deleteMessage: async (id) => {
        removed.push(id);
      },
    });
    await f.controller.openChat(bobId);
    const first = await sendFromAlice(f, bobId, "first", {
      id: "row-1",
      seq: "1",
    });
    const second = await sendFromAlice(f, bobId, "second", {
      id: "row-2",
      seq: "2",
    });
    expect(second.id).toBe("row-2");
    expect(await f.controller.deleteMessage(bobId, first.id)).toEqual({
      ok: true,
    });
    expect(removed).toEqual(["row-1"]);
    const messages = chatOf(f, bobId)!.messages;
    expect(messages.map((message) => message.id)).toEqual(["row-1", "row-2"]);
    expect(messages[0]).toMatchObject({
      id: "row-1",
      clientMsgId: first.clientMsgId,
      replayId: first.replayId,
      replayAuthor: aliceId,
      seq: "1",
      createdAt: first.createdAt,
      direction: "out",
      status: "sent",
      arrivalOrder: first.arrivalOrder,
      text: "",
      deleted: true,
    });
    expect(messages[0]!.frame).toBeUndefined();
    expect(messages[0]!.rev).toBeUndefined();
    expect(messages[0]!.sentAt).toBeUndefined();
    expect(messages[0]!.edited).toBeUndefined();
    expect(messages[1]!.text).toBe("second");
    expect(messages[1]!.deleted).toBeUndefined();
    f.controller.stop();
  });
  it("maps the failures of DELETE without touching the message", async () => {
    const failures: unknown[] = [];
    const f = await connected({
      deleteMessage: async () => {
        const failure = failures.shift();
        if (failure) throw failure;
      },
    });
    await f.controller.openChat(bobId);
    const mine = await sendFromAlice(f, bobId, "hello", {
      id: "row-1",
      seq: "1",
    });
    /* A row this client does not know never reaches the server. */
    expect(await f.controller.deleteMessage(bobId, "row-404")).toEqual({
      ok: false,
      error: "unknown_message",
    });
    failures.push(new ApiError(404, "not_found"));
    expect(await f.controller.deleteMessage(bobId, mine.id)).toEqual({
      ok: false,
      error: "unknown_message",
    });
    failures.push(new TypeError("Network unavailable"));
    expect(await f.controller.deleteMessage(bobId, mine.id)).toEqual({
      ok: false,
      error: "server_unavailable",
    });
    failures.push(new ApiError(0, "network_timeout"));
    expect(await f.controller.deleteMessage(bobId, mine.id)).toEqual({
      ok: false,
      error: "server_unavailable",
    });
    failures.push(new ApiError(503, "service_unavailable"));
    expect(await f.controller.deleteMessage(bobId, mine.id)).toEqual({
      ok: false,
      error: "server_unavailable",
    });
    failures.push(new ApiError(400, "invalid_request"));
    expect(await f.controller.deleteMessage(bobId, mine.id)).toEqual({
      ok: false,
      error: "send_failed",
    });
    const message = chatOf(f, bobId)!.messages[0]!;
    expect(message.text).toBe("hello");
    expect(message.deleted).toBeUndefined();
    f.controller.stop();
  });
  it("refuses a foreign, unsent, failed, unsequenced or erased row", async () => {
    const f = await connected({ deleteMessage: async () => undefined });
    await f.controller.openChat(bobId);
    deliver(f, {
      id: "row-1",
      seq: "1",
      ciphertext: peerText(newReplayMessageId(), "from Bob"),
    });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    expect(await f.controller.deleteMessage(bobId, "row-1")).toEqual({
      ok: false,
      error: "not_deletable",
    });
    /* Your own row that is still on its way has no server ID yet. */
    await f.controller.sendText("on the way");
    const sending = chatOf(f, bobId)!.messages.at(-1)!;
    expect(await f.controller.deleteMessage(bobId, sending.id)).toEqual({
      ok: false,
      error: "not_deletable",
    });
    /* The server confirmed the row but reported no sequence for it. */
    f.sockets[0]!.frame({ type: "sent", clientMsgId: sending.clientMsgId! });
    await waitFor(() => chatOf(f, bobId)!.messages.at(-1)!.status === "sent");
    expect(await f.controller.deleteMessage(bobId, sending.id)).toEqual({
      ok: false,
      error: "not_deletable",
    });
    /* A failed message keeps its text until a retry succeeds. */
    await f.controller.sendText("fails");
    const failed = chatOf(f, bobId)!.messages.at(-1)!;
    f.sockets[0]!.frame({ type: "error", clientMsgId: failed.clientMsgId });
    await waitFor(() => chatOf(f, bobId)!.messages.at(-1)!.status === "error");
    expect(await f.controller.deleteMessage(bobId, failed.id)).toEqual({
      ok: false,
      error: "not_deletable",
    });
    /* An erased row is not erased twice. */
    const mine = await sendFromAlice(f, bobId, "gone", {
      id: "row-9",
      seq: "9",
    });
    expect(await f.controller.deleteMessage(bobId, mine.id)).toEqual({
      ok: true,
    });
    expect(await f.controller.deleteMessage(bobId, mine.id)).toEqual({
      ok: false,
      error: "not_deletable",
    });
    f.controller.stop();
  });

  it("reports a second deletion of the same row while the first is in flight", async () => {
    let started = false;
    let release: (() => void) | undefined;
    const f = await connected({
      deleteMessage: () => {
        started = true;
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });
    await f.controller.openChat(bobId);
    const mine = await sendFromAlice(f, bobId, "hello", {
      id: "row-1",
      seq: "1",
    });
    const first = f.controller.deleteMessage(bobId, mine.id);
    await waitFor(() => started);
    expect(await f.controller.deleteMessage(bobId, mine.id)).toEqual({
      ok: false,
      error: "delete_pending",
    });
    release!();
    expect(await first).toEqual({ ok: true });
    expect(chatOf(f, bobId)!.messages[0]!.deleted).toBe(true);
    f.controller.stop();
  });
  it("erases a legacy row without a replay ID and a note in saved messages", async () => {
    const removed: string[] = [];
    const f = await connected({
      deleteMessage: async (id) => {
        removed.push(id);
      },
      getHistory: async (peerId) => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages:
          peerId === bobId
            ? [
                {
                  id: "row-7",
                  seq: "7",
                  direction: "out" as const,
                  clientMsgId: "18".repeat(16),
                  /* A row of an older protocol this client cannot open. */
                  payload: "AQIDBA==",
                  createdAt: rowTime(),
                  deliveredAt: null,
                },
              ]
            : [],
      }),
    });
    await f.controller.openChat(bobId);
    await waitFor(() => chatOf(f, bobId)?.historyLoaded === true);
    const legacy = chatOf(f, bobId)!.messages[0]!;
    expect(legacy).toMatchObject({ decryptFailed: true, text: "" });
    expect(legacy.replayId).toBeUndefined();
    expect(await f.controller.deleteMessage(bobId, "row-7")).toEqual({
      ok: true,
    });
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      id: "row-7",
      deleted: true,
      text: "",
    });
    /* Saved messages are yours alone, so nothing has to be agreed. */
    f.controller.openChat(aliceId);
    await waitFor(() => chatOf(f, aliceId)?.messages !== undefined);
    const note = await sendFromAlice(f, aliceId, "a note", {
      id: "row-8",
      seq: "8",
    });
    expect(await f.controller.deleteMessage(aliceId, note.id)).toEqual({
      ok: true,
    });
    expect(removed).toEqual(["row-7", "row-8"]);
    expect(chatOf(f, aliceId)!.messages[0]).toMatchObject({
      direction: "out",
      deleted: true,
      text: "",
    });
    f.controller.stop();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it("applies the frame from the peer and drops the unread mark", async () => {
    const f = await connected();
    /* Another chat is open, so the message from Bob is counted as unread. */
    await f.controller.openChat(charlieId);
    deliver(f, {
      id: "row-1",
      seq: "1",
      ciphertext: peerText(newReplayMessageId(), "from Bob"),
    });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    expect(chatOf(f, bobId)!.unreadCount).toBe(1);
    expect(chatOf(f, bobId)!.messages[0]!.countedUnread).toBe(true);
    erasedFrame(f, {
      id: "row-1",
      from: bobId,
      to: aliceId,
      seq: "1",
      changeSeq: "5",
    });
    await waitFor(() => chatOf(f, bobId)!.messages[0]!.deleted === true);
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      id: "row-1",
      direction: "in",
      seq: "1",
      text: "",
      deleted: true,
    });
    expect(chatOf(f, bobId)!.messages[0]!.countedUnread).toBeUndefined();
    expect(chatOf(f, bobId)!.unreadCount).toBe(0);
    /* A repeated frame is harmless. */
    erasedFrame(f, {
      id: "row-1",
      from: bobId,
      to: aliceId,
      seq: "1",
      changeSeq: "5",
    });
    await settle();
    expect(chatOf(f, bobId)!.messages).toHaveLength(1);
    expect(chatOf(f, bobId)!.unreadCount).toBe(0);
    f.controller.stop();
  });

  it("applies the frame of your own row on another device and in saved messages", async () => {
    const f = await connected();
    await f.controller.openChat(bobId);
    await sendFromAlice(f, bobId, "hello", { id: "row-1", seq: "1" });
    erasedFrame(f, {
      id: "row-1",
      from: aliceId,
      to: bobId,
      seq: "1",
      changeSeq: "6",
    });
    await waitFor(() => chatOf(f, bobId)!.messages[0]!.deleted === true);
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      direction: "out",
      text: "",
      deleted: true,
    });
    /* A note in saved messages travels to the other devices the same way. */
    f.controller.openChat(aliceId);
    await waitFor(() => chatOf(f, aliceId)?.messages !== undefined);
    await sendFromAlice(f, aliceId, "a note", { id: "row-2", seq: "2" });
    erasedFrame(f, {
      id: "row-2",
      from: aliceId,
      to: aliceId,
      seq: "2",
      changeSeq: "7",
    });
    await waitFor(() => chatOf(f, aliceId)!.messages[0]!.deleted === true);
    expect(chatOf(f, aliceId)!.messages[0]).toMatchObject({
      direction: "out",
      text: "",
      deleted: true,
    });
    f.controller.stop();
  });
  it("ignores unknown rows, cleared rows and a foreign direction", async () => {
    const f = await connected();
    await f.controller.openChat(bobId);
    await sendFromAlice(f, bobId, "mine", { id: "row-1", seq: "10" });
    const order = f.controller.getSnapshot().chats.map((chat) => chat.peerId);
    /* A row this chat does not hold. */
    erasedFrame(f, {
      id: "row-404",
      from: aliceId,
      to: bobId,
      seq: "11",
      changeSeq: "20",
    });
    /* The peer cannot erase a row that is yours. */
    erasedFrame(f, {
      id: "row-1",
      from: bobId,
      to: aliceId,
      seq: "10",
      changeSeq: "21",
    });
    await settle();
    expect(chatOf(f, bobId)!.messages[0]!.deleted).toBeUndefined();
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("mine");
    /* The chat was cleared past the sequence of the row. */
    clearedPast(f, bobId, "10");
    erasedFrame(f, {
      id: "row-1",
      from: aliceId,
      to: bobId,
      seq: "10",
      changeSeq: "22",
    });
    await settle();
    expect(chatOf(f, bobId)!.messages[0]!.deleted).toBeUndefined();
    /* A frame that belongs to neither side of this chat. */
    erasedFrame(f, {
      id: "row-1",
      from: charlieId,
      to: bobId,
      seq: "10",
      changeSeq: "23",
    });
    await settle();
    expect(f.controller.getSnapshot().chats.map((chat) => chat.peerId)).toEqual(
      order,
    );
    f.controller.stop();
  });

  it("shows a stub for an erased row that was never delivered", async () => {
    const f = await connected();
    await f.controller.openChat(charlieId);
    f.sockets[0]!.frame({
      type: "message",
      id: "row-5",
      from: bobId,
      seq: "5",
      ciphertext: "",
      createdAt: rowTime(2500),
      deleted: true,
    });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      id: "row-5",
      direction: "in",
      seq: "5",
      createdAt: rowTime(2500),
      text: "",
      deleted: true,
    });
    /* An erased row is neither unread nor a reason to read anything. */
    expect(chatOf(f, bobId)!.unreadCount).toBe(0);
    /* A row below the clear threshold is ignored. */
    clearedPast(f, bobId, "6");
    f.sockets[0]!.frame({
      type: "message",
      id: "row-6",
      from: bobId,
      seq: "6",
      ciphertext: "",
      createdAt: rowTime(3000),
      deleted: true,
    });
    await settle();
    expect(chatOf(f, bobId)!.messages).toHaveLength(1);
    f.controller.stop();
  });
  it("keeps the place of erased rows of the history and never revives them", async () => {
    const target = newReplayMessageId();
    const erasedClientMsgId = "19".repeat(16);
    const f = await connected({
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          {
            id: "row-1",
            seq: "1",
            direction: "out" as const,
            clientMsgId: erasedClientMsgId,
            payload: "",
            createdAt: rowTime(500),
            deliveredAt: null,
            changeSeq: "3",
            deleted: true,
          },
          {
            id: "row-2",
            seq: "2",
            direction: "in" as const,
            clientMsgId: "20".repeat(16),
            payload: peerText(target, "alive"),
            createdAt: rowTime(1000),
            deliveredAt: null,
          },
        ],
      }),
    });
    await f.controller.openChat(bobId);
    await waitFor(() => chatOf(f, bobId)?.historyLoaded === true);
    await settle();
    expect(chatOf(f, bobId)!.messages.map((message) => message.id)).toEqual([
      "row-1",
      "row-2",
    ]);
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      id: "row-1",
      clientMsgId: erasedClientMsgId,
      direction: "out",
      seq: "1",
      createdAt: rowTime(500),
      status: "sent",
      text: "",
      deleted: true,
    });
    expect(chatOf(f, bobId)!.messages[1]!.text).toBe("alive");
    expect(chatOf(f, bobId)!.messages[1]!.deleted).toBeUndefined();
    /* An older page with the live text never revives the erased row. */
    const erased = chatOf(f, bobId)!.messages[0]!;
    const live: ChatMessage = { ...erased, text: "old text", rev: 0 };
    delete live.deleted;
    expect(mergeMessages([erased], [live])[0]).toMatchObject({
      text: "",
      deleted: true,
    });
    expect(mergeMessages([live], [erased])[0]).toMatchObject({
      text: "",
      deleted: true,
    });
    expect(mergeMessages([live], [erased])[0]!.rev).toBeUndefined();
    f.controller.stop();
  });

  it("ignores an update of a row that was erased", async () => {
    const target = newReplayMessageId();
    const f = await connected();
    await f.controller.openChat(bobId);
    deliver(f, {
      id: "row-1",
      seq: "1",
      ciphertext: peerText(target, "original"),
    });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    erasedFrame(f, {
      id: "row-1",
      from: bobId,
      to: aliceId,
      seq: "1",
      changeSeq: "4",
    });
    await waitFor(() => chatOf(f, bobId)!.messages[0]!.deleted === true);
    f.sockets[0]!.frame({
      type: "message_updated",
      id: "row-1",
      from: bobId,
      to: aliceId,
      seq: "1",
      changeSeq: "5",
      payload: peerText(target, "late edit", 1),
    });
    await settle();
    expect(chatOf(f, bobId)!.messages[0]).toMatchObject({
      text: "",
      deleted: true,
    });
    expect(chatOf(f, bobId)!.messages[0]!.rev).toBeUndefined();
    f.controller.stop();
  });
  it("applies an erased row from the changedAfter catch-up", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const target = newReplayMessageId();
    const clientMsgId = "21".repeat(16);
    let lastChangeSeq = "300";
    const f = makeController({
      initialSession: session("token-a"),
      getConversations: async () => ({
        conversations: [
          {
            peerId: bobId,
            lastSeq: "1",
            lastCreatedAt: future(),
            lastChangeSeq,
          },
        ],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          {
            id: "row-1",
            seq: "1",
            direction: "out" as const,
            clientMsgId,
            payload: encryptHistoryEntry({
              historyKey: alice.historyKey,
              clientMsgId,
              peerId: bobId,
              senderId: aliceId,
              messageId: target,
              text: "original",
              sentAt,
            }),
            createdAt: rowTime(),
            deliveredAt: null,
          },
        ],
      }),
      getHistoryChangedAfter: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          {
            id: "row-1",
            seq: "1",
            direction: "out" as const,
            clientMsgId,
            payload: "",
            createdAt: rowTime(),
            deliveredAt: null,
            changeSeq: "350",
            deleted: true,
          },
        ],
      }),
    });
    f.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0]!.open();
    f.sockets[0]!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await f.controller.openChat(bobId);
    await f.controller.loadHistory(bobId);
    expect(chatOf(f, bobId)?.messages[0]?.text).toBe("original");
    /* The list reports a newer change number, so the row is read again. */
    lastChangeSeq = "350";
    const socket = f.sockets.at(-1)!;
    socket.close(1006);
    await vi.advanceTimersByTimeAsync(1500);
    await vi.advanceTimersByTimeAsync(0);
    f.sockets.at(-1)!.open();
    f.sockets.at(-1)!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() =>
      expect(chatOf(f, bobId)?.messages[0]?.deleted).toBe(true),
    );
    expect(chatOf(f, bobId)?.messages[0]?.text).toBe("");
    expect(chatOf(f, bobId)?.messages[0]?.rev).toBeUndefined();
    f.controller.stop();
  });
  it("keeps the order of the chat list", async () => {
    const f = await connected({ deleteMessage: async () => undefined });
    await f.controller.openChat(bobId);
    await sendFromAlice(f, bobId, "older", { id: "row-1", seq: "1" });
    f.controller.openChat(charlieId);
    await waitFor(() => chatOf(f, charlieId)?.messages !== undefined);
    await sendFromAlice(f, charlieId, "newer", { id: "row-2", seq: "2" });
    const order = f.controller.getSnapshot().chats.map((chat) => chat.peerId);
    expect(order).toEqual([charlieId, bobId]);
    expect(await f.controller.deleteMessage(bobId, "row-1")).toEqual({
      ok: true,
    });
    expect(f.controller.getSnapshot().chats.map((chat) => chat.peerId)).toEqual(
      order,
    );
    f.controller.stop();
  });
});

describe("ChatController linked Alice and Bob", () => {
  it("exchanges encrypted messages in both directions and reaches delivered", async () => {
    const sockets = new Map<string, TestSocket>();
    const idsByMessage = new Map<
      string,
      { sender: string; clientMsgId: string }
    >();
    let uuid = 0;
    const makeLinked = (userId: string) =>
      new TestSocketWithRouter((socket, frame) => {
        if (frame.type === "auth") {
          socket.frame({ type: "auth_ok", userId });
          return;
        }
        if (frame.type === "send") {
          const id = `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}`;
          idsByMessage.set(id, {
            sender: userId,
            clientMsgId: String(frame.clientMsgId),
          });
          socket.frame({
            type: "sent",
            clientMsgId: frame.clientMsgId,
            id,
            createdAt: new Date().toISOString(),
          });
          const to = String(frame.to);
          sockets.get(to)?.frame({
            type: "message",
            id,
            from: userId,
            ciphertext: frame.ciphertext,
            createdAt: new Date().toISOString(),
          });
          return;
        }
        if (frame.type === "ack")
          for (const id of frame.ids as string[]) {
            const record = idsByMessage.get(id);
            if (record)
              sockets.get(record.sender)?.frame({
                type: "delivered",
                id,
                clientMsgId: record.clientMsgId,
                at: new Date().toISOString(),
              });
          }
      });
    const create = (userId: string, own: typeof alice, peer: typeof bob) =>
      new ChatController(own, userId, null, {
        login: async () => ({
          token: `token-${userId}`,
          expiresAt: future(),
          userId,
        }),
        fetchPeerKeys: async () => userKeys(peer),
        socketFactory: () => {
          const socket = makeLinked(userId);
          sockets.set(userId, socket);
          return socket;
        },
        sendTimeoutMs: 1000,
      });
    const aliceController = create(aliceId, alice, bob);
    const bobController = create(bobId, bob, alice);
    aliceController.start();
    bobController.start();
    await waitFor(() => sockets.size === 2);
    sockets.get(aliceId)!.open();
    sockets.get(bobId)!.open();
    await waitFor(
      () =>
        aliceController.getSnapshot().connectionState === "connected" &&
        bobController.getSnapshot().connectionState === "connected",
    );
    await aliceController.openChat(bobId);
    await bobController.openChat(aliceId);
    await aliceController.sendText("hello Bob");
    await waitFor(
      () =>
        aliceController.getSnapshot().chats[0]?.messages[0]?.status ===
        "delivered",
    );
    expect(bobController.getSnapshot().chats[0]?.messages[0]?.text).toBe(
      "hello Bob",
    );
    await bobController.sendText("hello Alice");
    await waitFor(
      () =>
        bobController.getSnapshot().chats[0]?.messages.at(-1)?.status ===
        "delivered",
    );
    expect(aliceController.getSnapshot().chats[0]?.messages.at(-1)?.text).toBe(
      "hello Alice",
    );
    aliceController.stop();
    bobController.stop();
  });

  it("opens saved messages for your own ID without asking the server for keys", async () => {
    const f = makeController({
      initialSession: session("token"),
      getConversations: async () => ({ conversations: [] }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({ messages: [], hasMore: false }),
    });
    f.controller.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(aliceId);
    const state = f.controller.getSnapshot();
    expect(state.error).toBe("");
    expect(state.activePeer).toBe(aliceId);
    expect(state.chats.find((chat) => chat.peerId === aliceId)).toMatchObject({
      unreadCount: 0,
    });

    await f.controller.sendText("note to myself");
    const send = f.sockets[0]!.decoded().find((frame) => frame.type === "send");
    expect(send?.to).toBe(aliceId);
    expect(f.tokens).toEqual([]);
    expect(
      decryptTextMessage({
        recipientEncryptionPrivateKey: alice.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aliceId,
        recipientId: aliceId,
        ciphertext: String(send?.ciphertext),
      }),
    ).toMatchObject({ text: "note to myself" });
    f.controller.stop();
  });

  it("keeps your own notes out of unread counters and read markers", async () => {
    const f = makeController({
      initialSession: session("token"),
      isVisible: () => true,
      getConversations: async () => ({ conversations: [] }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({ messages: [], hasMore: false }),
    });
    f.controller.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(bobId);
    f.sockets[0]!.frame({
      type: "message",
      id: "self-row",
      from: aliceId,
      seq: "31",
      ciphertext: encryptTextMessage({
        senderEncryptionPrivateKey: alice.encryption.privateKey,
        recipientEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aliceId,
        recipientId: aliceId,
        text: "note while another chat is open",
        sentAt: Date.now(),
      }),
      createdAt: new Date().toISOString(),
    });
    await waitFor(() =>
      f.controller
        .getSnapshot()
        .chats.some(
          (chat) => chat.peerId === aliceId && chat.messages.length > 0,
        ),
    );
    const saved = f.controller
      .getSnapshot()
      .chats.find((chat) => chat.peerId === aliceId)!;
    expect(saved.unreadCount).toBe(0);
    expect(saved.messages[0]).toMatchObject({
      direction: "out",
      text: "note while another chat is open",
    });
    expect(saved.messages[0]?.countedUnread).toBeUndefined();

    await f.controller.openChat(aliceId);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(
      f.sockets[0]!.decoded().filter((frame) => frame.type === "read"),
    ).toEqual([]);
    f.controller.stop();
  });

  it("shows a note to yourself once after sent, message and a history load", async () => {
    const text = "single note to myself";
    const sentAt = Date.now();
    let sentClientMsgId = "";
    const f = makeController({
      initialSession: session("token"),
      isVisible: () => true,
      getConversations: async () => ({ conversations: [] }),
      getContacts: async () => ({ version: "0", blob: null }),
      getHistory: async () => ({
        hasMore: false,
        messages: sentClientMsgId
          ? [
              {
                id: "server-self-row",
                seq: "41",
                direction: "out" as const,
                clientMsgId: sentClientMsgId,
                payload: encryptHistoryEntry({
                  historyKey: alice.historyKey,
                  clientMsgId: sentClientMsgId,
                  peerId: aliceId,
                  senderId: aliceId,
                  text,
                  sentAt,
                }),
                createdAt: new Date(sentAt).toISOString(),
                deliveredAt: null,
              },
            ]
          : [],
      }),
    });
    f.controller.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await authenticate(f.sockets[0]!);
    await f.controller.openChat(aliceId);
    await waitFor(
      () =>
        f.controller.getSnapshot().chats.find((chat) => chat.peerId === aliceId)
          ?.hasMore === false,
    );
    await f.controller.sendText(text);
    const send = f.sockets[0]!.decoded().find(
      (frame) => frame.type === "send",
    )!;
    sentClientMsgId = String(send.clientMsgId);
    const createdAt = new Date(sentAt).toISOString();
    f.sockets[0]!.frame({
      type: "sent",
      clientMsgId: sentClientMsgId,
      id: "server-self-row",
      seq: "41",
      createdAt,
    });
    f.sockets[0]!.frame({
      type: "message",
      id: "server-self-row",
      from: aliceId,
      seq: "41",
      ciphertext: String(send.ciphertext),
      createdAt,
    });
    await waitFor(
      () =>
        f.controller.getSnapshot().chats.find((chat) => chat.peerId === aliceId)
          ?.messages.length === 1,
    );
    await f.controller.loadHistory(aliceId);
    const saved = f.controller
      .getSnapshot()
      .chats.find((chat) => chat.peerId === aliceId)!;
    expect(saved.messages).toHaveLength(1);
    expect(saved.messages[0]).toMatchObject({
      id: "server-self-row",
      text,
      direction: "out",
    });
    expect(saved.unreadCount).toBe(0);
    f.controller.stop();
  });
});

describe("device management", () => {
  const deviceId = "11".repeat(32);
  const otherDeviceId = "22".repeat(32);
  const deviceRow = (id: string, labelCiphertext: string, current = false) => ({
    deviceId: id,
    labelCiphertext,
    createdAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-02T00:00:00.000Z",
    current,
  });

  it("decrypts device labels and marks a damaged label as unknown", async () => {
    const f = makeController({
      initialSession: session("device-token"),
      getDevices: async () => ({
        devices: [
          deviceRow(
            deviceId,
            encryptDeviceLabel({
              historyKey: alice.historyKey,
              deviceId,
              browser: "Firefox",
              os: "Linux",
            }),
            true,
          ),
          deviceRow(otherDeviceId, "damaged ciphertext"),
        ],
      }),
    });

    await expect(f.controller.listDevices()).resolves.toEqual({
      ok: true,
      devices: [
        {
          deviceId,
          browser: "Firefox",
          os: "Linux",
          labelKnown: true,
          createdAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: "2026-01-02T00:00:00.000Z",
          current: true,
        },
        {
          deviceId: otherDeviceId,
          browser: "",
          os: "",
          labelKnown: false,
          createdAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: "2026-01-02T00:00:00.000Z",
          current: false,
        },
      ],
    });
  });

  it("refreshes the session once after a 401 while listing devices", async () => {
    let calls = 0;
    const f = makeController({
      initialSession: session("old-device-token"),
      getDevices: async (token) => {
        calls++;
        if (calls === 1) {
          expect(token).toBe("old-device-token");
          throw new ApiError(401, "unauthorized");
        }
        expect(token).toBe("token-1");
        return { devices: [] };
      },
    });

    await expect(f.controller.listDevices()).resolves.toEqual({
      ok: true,
      devices: [],
    });
    expect(calls).toBe(2);
    expect(f.getLoginCount()).toBe(1);
  });

  it.each([
    ["server errors", new ApiError(503, "unavailable")],
    ["network timeout", new ApiError(0, "network_timeout")],
    ["network TypeError", new TypeError("offline")],
  ])("maps %s to a network error", async (_name, error) => {
    const f = makeController({
      initialSession: session("device-token"),
      getDevices: async () => {
        throw error;
      },
    });

    await expect(f.controller.listDevices()).resolves.toEqual({
      ok: false,
      error: "network",
    });
  });

  it("maps a device list 429 to rate_limited", async () => {
    const f = makeController({
      initialSession: session("device-token"),
      getDevices: async () => {
        throw new ApiError(429, "rate_limited");
      },
    });

    await expect(f.controller.listDevices()).resolves.toEqual({
      ok: false,
      error: "rate_limited",
    });
  });

  it("treats a revoked device 404 as an already completed revocation", async () => {
    const f = makeController({
      initialSession: session("device-token"),
      revokeDevice: async () => {
        throw new ApiError(404, "not_found");
      },
    });

    await expect(f.controller.revokeDevice(deviceId)).resolves.toEqual({
      ok: true,
    });
  });

  it("rejects revoking the current device with a 409", async () => {
    const f = makeController({
      initialSession: session("device-token"),
      revokeDevice: async () => {
        throw new ApiError(409, "current_device");
      },
    });

    await expect(f.controller.revokeDevice(deviceId)).resolves.toEqual({
      ok: false,
      error: "failed",
    });
  });

  it("passes the device ID and session token to the revoke dependency", async () => {
    const revokeDevice = vi.fn(async () => {});
    const f = makeController({
      initialSession: session("device-token"),
      revokeDevice,
    });

    await expect(f.controller.revokeDevice(deviceId)).resolves.toEqual({
      ok: true,
    });
    expect(revokeDevice).toHaveBeenCalledExactlyOnceWith(
      deviceId,
      "device-token",
    );
  });

  it("reports a revoked device after session refresh and notifies once", async () => {
    const onDeviceRevoked = vi.fn();
    const f = makeController({
      initialSession: session("old-device-token"),
      login: async () => {
        throw new DeviceRevokedError();
      },
      getDevices: async () => {
        throw new ApiError(401, "unauthorized");
      },
      onDeviceRevoked,
    });

    await expect(f.controller.listDevices()).resolves.toEqual({
      ok: false,
      error: "revoked",
    });
    expect(onDeviceRevoked).toHaveBeenCalledTimes(1);
  });

  it("blocks other device operations while listing and releases the busy flag", async () => {
    let release!: (value: { devices: [] }) => void;
    const f = makeController({
      initialSession: session("device-token"),
      getDevices: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      revokeDevice: async () => {},
      revokeOtherDevices: async () => ({
        revoked: 0,
      }),
    });

    const listing = f.controller.listDevices();
    await waitFor(() => release !== undefined);
    await expect(f.controller.revokeDevice(deviceId)).resolves.toEqual({
      ok: false,
      error: "busy",
    });
    await expect(f.controller.revokeOtherDevices()).resolves.toEqual({
      ok: false,
      error: "busy",
    });
    release({ devices: [] });
    await expect(listing).resolves.toEqual({ ok: true, devices: [] });
    await expect(f.controller.revokeDevice(deviceId)).resolves.toEqual({
      ok: true,
    });
  });

  it("releases the busy flag after a device request fails", async () => {
    let attempts = 0;
    const f = makeController({
      initialSession: session("device-token"),
      revokeDevice: async () => {
        attempts++;
        if (attempts === 1) throw new TypeError("offline");
      },
    });

    await expect(f.controller.revokeDevice(deviceId)).resolves.toEqual({
      ok: false,
      error: "network",
    });
    await expect(f.controller.revokeDevice(deviceId)).resolves.toEqual({
      ok: true,
    });
    expect(attempts).toBe(2);
  });

  it("returns revoked counts and maps revoke-other 429 to rate_limited", async () => {
    const success = makeController({
      initialSession: session("device-token"),
      revokeOtherDevices: async () => ({
        revoked: 3,
      }),
    });
    await expect(success.controller.revokeOtherDevices()).resolves.toEqual({
      ok: true,
      revoked: 3,
    });

    const limited = makeController({
      initialSession: session("device-token"),
      revokeOtherDevices: async () => {
        throw new ApiError(429, "rate_limited");
      },
    });
    await expect(limited.controller.revokeOtherDevices()).resolves.toEqual({
      ok: false,
      error: "rate_limited",
    });
  });
});

class TestSocketWithRouter extends TestSocket {
  constructor(
    private readonly route: (
      socket: TestSocket,
      frame: Record<string, unknown>,
    ) => void,
  ) {
    super();
  }
  override send(frame: string) {
    super.send(frame);
    this.route(this, JSON.parse(frame) as Record<string, unknown>);
  }
}

describe("ChatController contact actions", () => {
  it("marks contacts ready only after successful loading and stays not ready on failure", async () => {
    const controller = contactController();
    expect(controller.getSnapshot().contactsReady).toBe(false);
    await loadContactBook(controller);
    expect(controller.getSnapshot().contactsReady).toBe(true);
    const failed = new ChatController(alice, aliceId, session("token"), {
      getContacts: async () => {
        throw new ApiError(500, "failed");
      },
    });
    await loadContactBook(failed);
    expect(failed.getSnapshot().contactsReady).toBe(false);
    controller.stop();
    failed.stop();
  });

  it("adds a contact after verifying the peer key and preserves chat state", async () => {
    let keyRequests = 0;
    let sent = "";
    const controller = contactController(
      {},
      {},
      {
        fetchPeerKeys: async () => {
          keyRequests++;
          return userKeys(bob);
        },
        putContacts: async (_token, _version, blob) => {
          sent = blob;
          return { version: "2" };
        },
      },
    );
    await loadContactBook(controller);
    const before = controller.getSnapshot();
    expect(await controller.addContact(bobId, " Bob ", " colleague ")).toEqual({
      ok: true,
    });
    expect(
      decryptContactBookFull({ historyKey: alice.historyKey, blob: sent }),
    ).toEqual({
      contacts: { [bobId]: "Bob" },
      notes: { [bobId]: "colleague" },
    });
    expect(controller.getSnapshot().contacts).toEqual({ [bobId]: "Bob" });
    expect(controller.getSnapshot().contactNotes).toEqual({
      [bobId]: "colleague",
    });
    expect(keyRequests).toBe(1);
    expect(controller.getSnapshot().chats).toEqual(before.chats);
    expect(controller.getSnapshot().activePeer).toBe(before.activePeer);
    expect(controller.getSnapshot().error).toBe(before.error);
    controller.stop();
  });

  it("refreshes encrypted contacts after a newer contacts_updated frame", async () => {
    let reads = 0;
    const getContacts = vi.fn(async () => {
      reads++;
      return reads === 1
        ? { version: "1", blob: null }
        : {
            version: "2",
            blob: encryptContactBook({
              historyKey: alice.historyKey,
              contacts: { [bobId]: "Remote Bob" },
              notes: { [bobId]: "remote note" },
            }),
          };
    });
    const controller = contactController({}, {}, { getContacts });
    await loadContactBook(controller);
    await deliverFrame(controller, { type: "contacts_updated", version: "2" });
    await waitFor(
      () => controller.getSnapshot().contacts[bobId] === "Remote Bob",
    );
    expect(controller.getSnapshot().contactNotes).toEqual({
      [bobId]: "remote note",
    });
    expect(getContacts).toHaveBeenCalledTimes(2);
    controller.stop();
  });

  it("refreshes contacts on reconnect but not as an extra first-connect read", async () => {
    vi.stubGlobal("window", {});
    let reads = 0;
    const f = makeController({
      initialSession: session("token-reconnect-contacts"),
      getContacts: async () => {
        reads++;
        return reads === 1
          ? { version: "1", blob: null }
          : {
              version: "2",
              blob: encryptContactBook({
                historyKey: alice.historyKey,
                contacts: { [bobId]: "After reconnect" },
                notes: {},
              }),
            };
      },
    });
    const onState = (
      f.controller as unknown as {
        connection: { handlers: { onState(state: "connected"): void } };
      }
    ).connection.handlers.onState;
    onState("connected");
    await waitFor(() => f.controller.getSnapshot().contactsReady);
    expect(reads).toBe(1);
    onState("connected");
    await waitFor(
      () => f.controller.getSnapshot().contacts[bobId] === "After reconnect",
    );
    expect(reads).toBe(2);
    f.controller.stop();
  });

  it.each(["1", "0", "", "12x", 2])(
    "ignores equal, older, or malformed contact update versions (%s)",
    async (version) => {
      const getContacts = vi.fn(async () => ({ version: "2", blob: null }));
      const controller = contactController(
        { [bobId]: "Bob" },
        {},
        { getContacts },
      );
      await loadContactBook(controller);
      const before = controller.getSnapshot();
      await deliverFrame(controller, { type: "contacts_updated", version });
      expect(getContacts).toHaveBeenCalledTimes(1);
      expect(controller.getSnapshot()).toEqual(before);
      controller.stop();
    },
  );

  it("keeps local contact edits when an older background read overlaps a save", async () => {
    let releaseSave!: (value: { version: string }) => void;
    let releaseRead!: (value: ContactBookResponse) => void;
    let saveStarted!: () => void;
    let refreshStarted!: () => void;
    const saveGate = new Promise<{ version: string }>((resolve) => {
      releaseSave = resolve;
    });
    const started = new Promise<void>((resolve) => {
      saveStarted = resolve;
    });
    const refreshing = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    let reads = 0;
    const controller = contactController(
      {},
      {},
      {
        getContacts: async () => {
          reads++;
          if (reads === 1) return { version: "1", blob: null };
          refreshStarted();
          return new Promise<ContactBookResponse>((resolve) => {
            releaseRead = resolve;
          });
        },
        putContacts: async () => {
          saveStarted();
          return saveGate;
        },
      },
    );
    await loadContactBook(controller);
    await deliverFrame(controller, { type: "contacts_updated", version: "2" });
    await refreshing;
    const edit = controller.addContact(bobId, "Local Bob");
    await started;
    releaseRead({
      version: "1",
      blob: encryptContactBook({
        historyKey: alice.historyKey,
        contacts: {},
        notes: {},
      }),
    });
    releaseSave({ version: "2" });
    await expect(edit).resolves.toEqual({ ok: true });
    expect(controller.getSnapshot().contacts).toEqual({ [bobId]: "Local Bob" });
    controller.stop();
  });

  it("re-reads a newer remote contacts version received during a local write", async () => {
    let releaseSave!: (value: { version: string }) => void;
    let saveStarted!: () => void;
    const saveGate = new Promise<{ version: string }>((resolve) => {
      releaseSave = resolve;
    });
    const started = new Promise<void>((resolve) => {
      saveStarted = resolve;
    });
    let reads = 0;
    const controller = contactController(
      {},
      {},
      {
        getContacts: async () => {
          reads++;
          return reads === 1
            ? { version: "1", blob: null }
            : {
                version: "3",
                blob: encryptContactBook({
                  historyKey: alice.historyKey,
                  contacts: {
                    [bobId]: "Local Bob",
                    [charlieId]: "Remote Carol",
                  },
                  notes: {},
                }),
              };
        },
        putContacts: async () => {
          saveStarted();
          return saveGate;
        },
      },
    );
    await loadContactBook(controller);
    const edit = controller.addContact(bobId, "Local Bob");
    await started;
    await deliverFrame(controller, { type: "contacts_updated", version: "3" });
    expect(reads).toBe(1);
    releaseSave({ version: "2" });
    await expect(edit).resolves.toEqual({ ok: true });
    await waitFor(
      () => controller.getSnapshot().contacts[charlieId] === "Remote Carol",
    );
    expect(controller.getSnapshot().contacts).toEqual({
      [bobId]: "Local Bob",
      [charlieId]: "Remote Carol",
    });
    expect(
      (controller as unknown as { contactsVersion: string }).contactsVersion,
    ).toBe("3");
    expect(reads).toBe(2);
    controller.stop();
  });

  it("does not re-read for the local write's own contacts update frame", async () => {
    let releaseSave!: (value: { version: string }) => void;
    let saveStarted!: () => void;
    const saveGate = new Promise<{ version: string }>((resolve) => {
      releaseSave = resolve;
    });
    const started = new Promise<void>((resolve) => {
      saveStarted = resolve;
    });
    const getContacts = vi.fn(async () => ({ version: "1", blob: null }));
    const controller = contactController(
      {},
      {},
      {
        getContacts,
        putContacts: async () => {
          saveStarted();
          return saveGate;
        },
      },
    );
    await loadContactBook(controller);
    const edit = controller.addContact(bobId, "Local Bob");
    await started;
    await deliverFrame(controller, { type: "contacts_updated", version: "2" });
    releaseSave({ version: "2" });
    await expect(edit).resolves.toEqual({ ok: true });
    expect(getContacts).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().contacts).toEqual({ [bobId]: "Local Bob" });
    controller.stop();
  });

  it("silently ignores contact refresh fetch and decrypt failures", async () => {
    const getContacts = vi.fn(async () => ({ version: "2", blob: "broken" }));
    const controller = contactController(
      { [bobId]: "Bob" },
      {},
      { getContacts },
    );
    await loadContactBook(controller);
    const before = controller.getSnapshot();
    await deliverFrame(controller, { type: "contacts_updated", version: "2" });
    await waitFor(() => getContacts.mock.calls.length === 2);
    await Promise.resolve();
    expect(controller.getSnapshot()).toEqual(before);
    expect(controller.getSnapshot().contactsError).toBe(false);
    controller.stop();
  });

  it.each(["", "A".repeat(64), "A".repeat(65)])(
    "rejects invalid contact ID %s without network",
    async (id) => {
      const fetchPeerKeys = vi.fn(async () => userKeys(bob));
      const putContacts = vi.fn(async () => ({ version: "2" }));
      const controller = contactController(
        {},
        {},
        { fetchPeerKeys, putContacts },
      );
      await loadContactBook(controller);
      expect(await controller.addContact(id, "Bob")).toEqual({
        ok: false,
        error: "invalid_id",
      });
      expect(fetchPeerKeys).not.toHaveBeenCalled();
      expect(putContacts).not.toHaveBeenCalled();
      controller.stop();
    },
  );

  it("rejects own IDs, unloaded books, duplicate contacts, and full books synchronously", async () => {
    const putContacts = vi.fn(async () => ({ version: "2" }));
    const fetchPeerKeys = vi.fn(async () => userKeys(bob));
    const unloaded = contactController({}, {}, { putContacts, fetchPeerKeys });
    expect(await unloaded.addContact(bobId, "Bob")).toEqual({
      ok: false,
      error: "contacts_not_loaded",
    });
    expect(await unloaded.addContact(aliceId, "Alice")).toEqual({
      ok: false,
      error: "own_id",
    });
    const existing = contactController(
      { [bobId]: "Bob" },
      {},
      { putContacts, fetchPeerKeys },
    );
    await loadContactBook(existing);
    expect(await existing.addContact(bobId, "Bobby")).toEqual({
      ok: false,
      error: "already_contact",
    });
    const fullContacts = Object.fromEntries(
      Array.from({ length: 1000 }, (_, i) => [
        i.toString(16).padStart(64, "0"),
        "X",
      ]),
    );
    const full = contactController(
      fullContacts,
      {},
      { putContacts, fetchPeerKeys },
    );
    await loadContactBook(full);
    expect(await full.addContact(charlieId, "Charlie")).toEqual({
      ok: false,
      error: "limit_reached",
    });
    expect(putContacts).not.toHaveBeenCalled();
    expect(fetchPeerKeys).not.toHaveBeenCalled();
    unloaded.stop();
    existing.stop();
    full.stop();

    const entries = Object.fromEntries(
      Array.from({ length: 999 }, (_, i) => [
        (i + 1).toString(16).padStart(64, "0"),
        "X",
      ]),
    );
    const nearLimit = contactController(entries);
    await loadContactBook(nearLimit);
    expect(await nearLimit.addContact(charlieId, "Charlie")).toEqual({
      ok: true,
    });
    expect(Object.keys(nearLimit.getSnapshot().contacts)).toHaveLength(1000);
    nearLimit.stop();
  });

  it("rejects contact actions while contactsError is set without network calls", async () => {
    const putContacts = vi.fn(async () => ({ version: "2" }));
    const controller = contactController({}, {}, { putContacts });
    await loadContactBook(controller);
    (
      controller as unknown as { state: { contactsError: boolean } }
    ).state.contactsError = true;
    expect(await controller.addContact(bobId, "Bob")).toEqual({
      ok: false,
      error: "contacts_not_loaded",
    });
    expect(await controller.renameContact(bobId, "Bob")).toEqual({
      ok: false,
      error: "contacts_not_loaded",
    });
    expect(await controller.saveContactNote(bobId, "note")).toEqual({
      ok: false,
      error: "contacts_not_loaded",
    });
    expect(await controller.removeContact(bobId)).toEqual({
      ok: false,
      error: "contacts_not_loaded",
    });
    expect(putContacts).not.toHaveBeenCalled();
    controller.stop();
  });

  it("validates names and descriptions by trimmed code points and controls", async () => {
    const controller = contactController();
    await loadContactBook(controller);
    expect(await controller.addContact(bobId, "  ")).toEqual({
      ok: false,
      error: "name_required",
    });
    expect(await controller.addContact(bobId, "x".repeat(65))).toEqual({
      ok: false,
      error: "name_too_long",
    });
    expect(await controller.addContact(bobId, "Bob\u0001")).toEqual({
      ok: false,
      error: "name_invalid",
    });
    expect(await controller.addContact(bobId, "Bob", "x".repeat(201))).toEqual({
      ok: false,
      error: "note_too_long",
    });
    expect(await controller.addContact(bobId, "Bob", "line\nbreak")).toEqual({
      ok: false,
      error: "note_invalid",
    });
    expect(await controller.addContact(bobId, "Bob", "   ")).toEqual({
      ok: true,
    });
    expect(controller.getSnapshot().contactNotes[bobId]).toBeUndefined();
    const fresh = contactController();
    await loadContactBook(fresh);
    expect(await fresh.addContact(bobId, "Bob", "\n")).toEqual({ ok: true });
    expect(fresh.getSnapshot().contactNotes[bobId]).toBeUndefined();
    fresh.stop();
    expect(
      await controller.addContact(charlieId, "Bob", "x".repeat(200)),
    ).toEqual({
      ok: true,
    });
    controller.stop();

    const edge = contactController();
    await loadContactBook(edge);
    expect(
      await edge.addContact(bobId, "N".repeat(64), "😀".repeat(200)),
    ).toEqual({ ok: true });
    edge.stop();
  });

  it("trims edge control characters from contact names and notes", async () => {
    const controller = contactController();
    await loadContactBook(controller);
    let saved = "";
    (
      controller as unknown as { deps: ChatControllerDependencies }
    ).deps.putContacts = async (_token, _version, blob) => {
      saved = blob;
      return { version: "2" };
    };
    expect(await controller.addContact(bobId, "Bob\n", "note\n")).toEqual({
      ok: true,
    });
    expect(
      decryptContactBookFull({ historyKey: alice.historyKey, blob: saved }),
    ).toEqual({
      contacts: { [bobId]: "Bob" },
      notes: { [bobId]: "note" },
    });
    expect(await controller.addContact(charlieId, "Bo\nb")).toEqual({
      ok: false,
      error: "name_invalid",
    });
    expect(await controller.renameContact(bobId, "Robert\n")).toEqual({
      ok: true,
    });
    expect(await controller.saveContactNote(bobId, "no\nte")).toEqual({
      ok: false,
      error: "note_invalid",
    });
    expect(await controller.saveContactNote(bobId, "note\n")).toEqual({
      ok: true,
    });
    expect(controller.getSnapshot().contactNotes[bobId]).toBe("note");
    controller.stop();
  });

  it("maps peer key and save failures without changing contact state", async () => {
    for (const [error, expected] of [
      [new ApiError(404, "not_found"), "user_not_found"],
      [new ApiError(0, "offline"), "server_unavailable"],
      [new TypeError("offline"), "server_unavailable"],
      [new ApiError(500, "failed"), "bad_peer_key"],
    ] as const) {
      const controller = contactController(
        {},
        {},
        {
          fetchPeerKeys: async () => {
            throw error;
          },
        },
      );
      await loadContactBook(controller);
      expect(await controller.addContact(bobId, "Bob")).toEqual({
        ok: false,
        error: expected,
      });
      controller.stop();
    }
    const wrongPeerKey = contactController(
      {},
      {},
      {
        fetchPeerKeys: async () => userKeys(charlie),
      },
    );
    await loadContactBook(wrongPeerKey);
    expect(await wrongPeerKey.addContact(bobId, "Bob")).toEqual({
      ok: false,
      error: "bad_peer_key",
    });
    wrongPeerKey.stop();
    for (const [error, expected] of [
      [new ApiError(500, "failed"), "save_failed"],
      [new TypeError("offline"), "server_unavailable"],
    ] as const) {
      const controller = contactController(
        {},
        {},
        {
          putContacts: async () => {
            throw error;
          },
        },
      );
      await loadContactBook(controller);
      const before = controller.getSnapshot();
      expect(await controller.addContact(bobId, "Bob")).toEqual({
        ok: false,
        error: expected,
      });
      expect(controller.getSnapshot().contacts).toEqual(before.contacts);
      controller.stop();
    }
    const oversized = contactController();
    await loadContactBook(oversized);
    const encrypt = vi
      .spyOn(cryptoModule, "encryptContactBook")
      .mockImplementation(() => {
        throw new RangeError("too large");
      });
    expect(await oversized.addContact(bobId, "Bob")).toEqual({
      ok: false,
      error: "book_too_large",
    });
    expect(encrypt).toHaveBeenCalled();
    encrypt.mockRestore();
    oversized.stop();
  });

  it("maps non-RangeError contact book encryption failures to save_failed", async () => {
    const controller = contactController();
    await loadContactBook(controller);
    const encrypt = vi
      .spyOn(cryptoModule, "encryptContactBook")
      .mockImplementation(() => {
        throw new TypeError("invalid");
      });
    expect(await controller.addContact(bobId, "Bob")).toEqual({
      ok: false,
      error: "save_failed",
    });
    expect(encrypt).toHaveBeenCalled();
    encrypt.mockRestore();
    controller.stop();
  });

  it("reapplies add to the fresh book after a conflict and rejects duplicates", async () => {
    let writes = 0;
    const controller = contactController(
      {},
      {},
      {
        getContacts: async () => ({ version: "1", blob: null }),
        putContacts: async () => {
          writes++;
          throw new ApiError(409, "version_conflict", {
            version: "2",
            blob: encryptContactBook({
              historyKey: alice.historyKey,
              contacts: { [bobId]: "Remote" },
            }),
          });
        },
      },
    );
    await loadContactBook(controller);
    expect(await controller.addContact(bobId, "Bob")).toEqual({
      ok: false,
      error: "already_contact",
    });
    expect(writes).toBe(1);
    expect(controller.getSnapshot().contacts[bobId]).toBe("Remote");
    controller.stop();

    let mergeWrites = 0;
    let retried = "";
    const merges = contactController(
      {},
      {},
      {
        putContacts: async (_token, _version, blob) => {
          mergeWrites++;
          if (mergeWrites === 1)
            throw new ApiError(409, "version_conflict", {
              version: "2",
              blob: encryptContactBook({
                historyKey: alice.historyKey,
                contacts: { [charlieId]: "Charlie" },
              }),
            });
          retried = blob;
          return { version: "3" };
        },
      },
    );
    await loadContactBook(merges);
    expect(await merges.addContact(bobId, "Bob")).toEqual({ ok: true });
    expect(
      decryptContactBookFull({ historyKey: alice.historyKey, blob: retried })
        .contacts,
    ).toEqual({
      [bobId]: "Bob",
      [charlieId]: "Charlie",
    });
    merges.stop();
  });

  it("renames while retaining notes and reports conflicts against fresh removals", async () => {
    const controller = contactController(
      { [bobId]: "Bob" },
      { [bobId]: "Note" },
    );
    await loadContactBook(controller);
    let blob = "";
    (
      controller as unknown as { deps: ChatControllerDependencies }
    ).deps.putContacts = async (_t, _v, value) => {
      blob = value;
      return { version: "2" };
    };
    expect(await controller.renameContact(bobId, "Robert")).toEqual({
      ok: true,
    });
    expect(
      decryptContactBookFull({ historyKey: alice.historyKey, blob }).notes[
        bobId
      ],
    ).toBe("Note");
    expect(await controller.renameContact(bobId, "R".repeat(65))).toEqual({
      ok: false,
      error: "name_too_long",
    });
    controller.stop();

    let writes = 0;
    const conflicted = contactController(
      { [bobId]: "Bob" },
      {},
      {
        putContacts: async () => {
          writes++;
          throw new ApiError(409, "version_conflict", {
            version: "3",
            blob: encryptContactBook({
              historyKey: alice.historyKey,
              contacts: { [charlieId]: "Charlie" },
            }),
          });
        },
      },
    );
    await loadContactBook(conflicted);
    expect(await conflicted.renameContact(bobId, "Bobby")).toEqual({
      ok: false,
      error: "not_a_contact",
    });
    expect(conflicted.getSnapshot().contacts).toEqual({
      [charlieId]: "Charlie",
    });
    expect(writes).toBe(1);
    conflicted.stop();
  });

  it("saves and clears notes, removes contacts, and treats remote removal as success", async () => {
    const controller = contactController(
      { [bobId]: "Bob", [charlieId]: "Charlie" },
      { [bobId]: "old", [charlieId]: "keep" },
    );
    await loadContactBook(controller);
    expect(await controller.saveContactNote(bobId, "new")).toEqual({
      ok: true,
    });
    expect(controller.getSnapshot().contactNotes[bobId]).toBe("new");
    expect(await controller.saveContactNote(bobId, "  ")).toEqual({ ok: true });
    expect(controller.getSnapshot().contactNotes[bobId]).toBeUndefined();
    expect(await controller.removeContact(bobId)).toEqual({ ok: true });
    expect(controller.getSnapshot().contacts).toEqual({
      [charlieId]: "Charlie",
    });
    expect(controller.getSnapshot().contactNotes).toEqual({
      [charlieId]: "keep",
    });
    expect(controller.getSnapshot().chats).toEqual([]);
    expect(controller.getSnapshot().activePeer).toBe("");
    controller.stop();

    let removeWrites = 0;
    const conflicted = contactController(
      { [bobId]: "Bob" },
      {},
      {
        putContacts: async () => {
          removeWrites++;
          if (removeWrites === 1)
            throw new ApiError(409, "version_conflict", {
              version: "2",
              blob: encryptContactBook({
                historyKey: alice.historyKey,
                contacts: { [charlieId]: "Charlie" },
              }),
            });
          return { version: "3" };
        },
      },
    );
    await loadContactBook(conflicted);
    expect(await conflicted.removeContact(bobId)).toEqual({ ok: true });
    expect(conflicted.getSnapshot().contacts).toEqual({
      [charlieId]: "Charlie",
    });
    conflicted.stop();
  });

  it("keeps a remote rename when saving a note after a version conflict", async () => {
    let writes = 0;
    let saved = "";
    const fresh = encryptContactBook({
      historyKey: alice.historyKey,
      contacts: { [bobId]: "Remote name" },
      notes: { [bobId]: "remote note" },
    });
    const controller = contactController(
      { [bobId]: "Bob" },
      {},
      {
        putContacts: async (_token, _version, blob) => {
          writes++;
          if (writes === 1)
            throw new ApiError(409, "version_conflict", {
              version: "2",
              blob: fresh,
            });
          saved = blob;
          return { version: "3" };
        },
      },
    );
    await loadContactBook(controller);
    expect(await controller.saveContactNote(bobId, "local note")).toEqual({
      ok: true,
    });
    expect(
      decryptContactBookFull({ historyKey: alice.historyKey, blob: saved }),
    ).toEqual({
      contacts: { [bobId]: "Remote name" },
      notes: { [bobId]: "local note" },
    });
    controller.stop();
  });

  it("rejects saving a note for a missing contact before and after a conflict", async () => {
    const putContacts = vi.fn(async () => ({ version: "2" }));
    const missing = contactController({}, {}, { putContacts });
    await loadContactBook(missing);
    expect(await missing.saveContactNote(bobId, "valid note")).toEqual({
      ok: false,
      error: "not_a_contact",
    });
    expect(putContacts).not.toHaveBeenCalled();
    missing.stop();

    let writes = 0;
    const freshBlob = encryptContactBook({
      historyKey: alice.historyKey,
      contacts: { [charlieId]: "Charlie" },
      notes: { [charlieId]: "keep" },
    });
    const conflicted = contactController(
      { [bobId]: "Bob" },
      { [bobId]: "old" },
      {
        putContacts: async () => {
          writes++;
          throw new ApiError(409, "version_conflict", {
            version: "2",
            blob: freshBlob,
          });
        },
      },
    );
    await loadContactBook(conflicted);
    expect(await conflicted.saveContactNote(bobId, "new note")).toEqual({
      ok: false,
      error: "not_a_contact",
    });
    expect(writes).toBe(1);
    expect(conflicted.getSnapshot().contacts).toEqual({
      [charlieId]: "Charlie",
    });
    expect(conflicted.getSnapshot().contactNotes).toEqual({
      [charlieId]: "keep",
    });
    conflicted.stop();
  });

  it("rejects rename, note, and remove for missing contacts and unloaded books", async () => {
    const controller = contactController();
    expect(await controller.renameContact(bobId, "Bob")).toEqual({
      ok: false,
      error: "contacts_not_loaded",
    });
    expect(await controller.saveContactNote(bobId, "note")).toEqual({
      ok: false,
      error: "contacts_not_loaded",
    });
    expect(await controller.removeContact(bobId)).toEqual({
      ok: false,
      error: "contacts_not_loaded",
    });
    await loadContactBook(controller);
    expect(await controller.renameContact(bobId, " ")).toEqual({
      ok: false,
      error: "name_required",
    });
    expect(await controller.renameContact(aliceId, "Alice")).toEqual({
      ok: false,
      error: "not_a_contact",
    });
    expect(await controller.saveContactNote(bobId, "x".repeat(201))).toEqual({
      ok: false,
      error: "note_too_long",
    });
    expect(await controller.removeContact(bobId)).toEqual({
      ok: false,
      error: "not_a_contact",
    });
    controller.stop();
  });
});

describe("ChatController profiles", () => {
  const profileFixture = (
    owner: typeof alice,
    ownerId: string,
    recipient: typeof alice,
    recipientId: string,
    name: string,
    about: string,
    version: string,
  ) => ({
    ownerId,
    version,
    blob: encryptProfile({
      profileKey: deriveProfileKey(owner.historyKey),
      ownerId,
      name,
      about,
    }),
    wrap: wrapProfileKey({
      ownerEncryptionPrivateKey: owner.encryption.privateKey,
      recipientEncryptionPublicKey: recipient.encryption.publicKey,
      ownerId,
      recipientId,
      profileKey: deriveProfileKey(owner.historyKey),
    }),
  });
  const load = (controller: ChatController) =>
    (controller as unknown as { loadProfiles(): Promise<void> }).loadProfiles();

  it("loads and decrypts the owner's profile", async () => {
    const own = encryptProfile({
      profileKey: deriveProfileKey(alice.historyKey),
      ownerId: aliceId,
      name: "Alice",
      about: "Hello",
    });
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({ version: "1", blob: own }),
        getProfiles: async () => ({ items: [], nextAfter: null }),
      },
    );
    await load(controller);
    expect(controller.getSnapshot()).toMatchObject({
      ownProfile: { name: "Alice", about: "Hello" },
      ownProfileReady: true,
    });
    controller.stop();
  });

  it("marks an empty profile as loaded", async () => {
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({ version: "0", blob: null }),
        getProfiles: async () => ({ items: [], nextAfter: null }),
      },
    );
    await load(controller);
    expect(controller.getSnapshot()).toMatchObject({
      ownProfile: null,
      ownProfileReady: true,
    });
    controller.stop();
  });

  it("loads profiles over multiple pages and skips the owner", async () => {
    const first = profileFixture(bob, bobId, alice, aliceId, "Bob", "B", "1");
    const second = profileFixture(
      charlie,
      charlieId,
      alice,
      aliceId,
      "Charlie",
      "C",
      "2",
    );
    let calls = 0;
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({ version: "0", blob: null }),
        getProfiles: async () =>
          ++calls === 1
            ? {
                items: [first, { ...first, ownerId: aliceId }],
                nextAfter: bobId,
              }
            : { items: [second], nextAfter: null },
      },
    );
    await load(controller);
    expect(controller.getSnapshot().peerProfiles).toEqual({
      [bobId]: { name: "Bob", about: "B" },
      [charlieId]: { name: "Charlie", about: "C" },
    });
    controller.stop();
  });

  it("skips invalid wrappers and continues with valid profiles", async () => {
    const valid = profileFixture(bob, bobId, alice, aliceId, "Bob", "B", "1");
    const wrongWrap = profileFixture(
      charlie,
      charlieId,
      bob,
      bobId,
      "Charlie",
      "C",
      "1",
    );
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({ version: "0", blob: null }),
        getProfiles: async () => ({
          items: [wrongWrap, valid],
          nextAfter: null,
        }),
      },
    );
    await expect(load(controller)).resolves.toBeUndefined();
    expect(controller.getSnapshot().peerProfiles).toEqual({
      [bobId]: { name: "Bob", about: "B" },
    });
    controller.stop();
  });

  it("keeps a newer peer profile when an older page arrives", async () => {
    const newer = profileFixture(bob, bobId, alice, aliceId, "New", "", "2");
    const older = profileFixture(bob, bobId, alice, aliceId, "Old", "", "1");
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({ version: "0", blob: null }),
        getProfiles: async () => ({ items: [newer], nextAfter: null }),
      },
    );
    await load(controller);
    const deps = (controller as unknown as { deps: ChatControllerDependencies })
      .deps;
    deps.getProfiles = async () => ({ items: [older], nextAfter: null });
    await load(controller);
    expect(controller.getSnapshot().peerProfiles[bobId]?.name).toBe("New");
    controller.stop();
  });

  it.each([
    ["", "", "name_required"],
    ["x".repeat(65), "", "name_too_long"],
    ["Valid", "x".repeat(201), "about_too_long"],
    ["Bad\nname", "", "invalid_chars"],
    ["Bad\u202Ename", "", "invalid_chars"],
    ["Valid", "Bad\u0000about", "invalid_chars"],
  ] as const)(
    "rejects invalid profile input (%s)",
    async (name, about, error) => {
      const putProfile = vi.fn(async () => ({ version: "2" }));
      const controller = contactController(
        {},
        {},
        {
          getProfile: async () => ({ version: "0", blob: null }),
          getProfiles: async () => ({ items: [], nextAfter: null }),
          putProfile,
        },
      );
      await load(controller);
      expect(await controller.saveOwnProfile(name, about)).toEqual({
        ok: false,
        error,
      });
      expect(putProfile).not.toHaveBeenCalled();
      controller.stop();
    },
  );

  it("saves trimmed values using the current base version", async () => {
    const sent: string[] = [];
    const current = encryptProfile({
      profileKey: deriveProfileKey(alice.historyKey),
      ownerId: aliceId,
      name: "Old",
      about: "",
    });
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({ version: "4", blob: current }),
        getProfiles: async () => ({ items: [], nextAfter: null }),
        putProfile: async (_token, version, blob) => {
          sent.push(version, blob);
          return { version: "5" };
        },
      },
    );
    await load(controller);
    expect(await controller.saveOwnProfile(" Alice ", " about ")).toEqual({
      ok: true,
    });
    expect(sent[0]).toBe("4");
    expect(controller.getSnapshot().ownProfile).toEqual({
      name: "Alice",
      about: "about",
    });
    controller.stop();
  });

  it("leaves the own profile unready when decryption fails", async () => {
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => {
          throw new ApiError(500, "failed");
        },
        getProfiles: async () => ({ items: [], nextAfter: null }),
      },
    );
    await expect(load(controller)).resolves.toBeUndefined();
    expect(controller.getSnapshot().ownProfileReady).toBe(false);
    controller.stop();
  });

  it("refreshes a peer after a newer profile_updated frame", async () => {
    const peer = profileFixture(
      bob,
      bobId,
      alice,
      aliceId,
      "Bob newer",
      "",
      "2",
    );
    const controller = contactController(
      {},
      {},
      { getPeerProfile: async () => peer },
    );
    await deliverFrame(controller, {
      type: "profile_updated",
      owner: bobId,
      version: "2",
    });
    await waitFor(
      () => controller.getSnapshot().peerProfiles[bobId]?.name === "Bob newer",
    );
    controller.stop();
  });

  it("does not refresh a peer for equal or older versions", async () => {
    const getPeerProfile = vi.fn(async () =>
      profileFixture(bob, bobId, alice, aliceId, "Bob", "", "1"),
    );
    const controller = contactController({}, {}, { getPeerProfile });
    const versions = (
      controller as unknown as { peerProfileVersions: Map<string, string> }
    ).peerProfileVersions;
    versions.set(bobId, "2");
    await deliverFrame(controller, {
      type: "profile_updated",
      owner: bobId,
      version: "2",
    });
    await deliverFrame(controller, {
      type: "profile_updated",
      owner: bobId,
      version: "1",
    });
    expect(getPeerProfile).not.toHaveBeenCalled();
    controller.stop();
  });

  it.each([
    { owner: "not-an-id", version: "3" },
    { owner: bobId, version: "not-a-version" },
    { owner: bobId, version: 4 },
  ])("ignores malformed profile_updated frames", async (value) => {
    const getPeerProfile = vi.fn(async () =>
      profileFixture(bob, bobId, alice, aliceId, "Bob", "", "1"),
    );
    const controller = contactController({}, {}, { getPeerProfile });
    await deliverFrame(controller, {
      type: "profile_updated",
      ...value,
    } as IncomingFrame);
    expect(getPeerProfile).not.toHaveBeenCalled();
    controller.stop();
  });

  it("ignores profile_updated frames after stop", async () => {
    const getPeerProfile = vi.fn(async () =>
      profileFixture(bob, bobId, alice, aliceId, "Bob", "", "1"),
    );
    const controller = contactController({}, {}, { getPeerProfile });
    controller.stop();
    await deliverFrame(controller, {
      type: "profile_updated",
      owner: bobId,
      version: "1",
    });
    expect(getPeerProfile).not.toHaveBeenCalled();
  });

  it("retries a profile save after a version conflict", async () => {
    const versions: string[] = [];
    const current = encryptProfile({
      profileKey: deriveProfileKey(alice.historyKey),
      ownerId: aliceId,
      name: "Old",
      about: "",
    });
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({ version: "4", blob: current }),
        getProfiles: async () => ({ items: [], nextAfter: null }),
        putProfile: async (_token, version) => {
          versions.push(version);
          if (versions.length === 1)
            throw new ApiError(409, "version_conflict", { version: "5" });
          return { version: "6" };
        },
      },
    );
    await load(controller);
    expect(await controller.saveOwnProfile("Updated")).toEqual({ ok: true });
    expect(versions).toEqual(["4", "5"]);
    controller.stop();
  });

  it("returns server_unavailable for a network failure while saving", async () => {
    const current = encryptProfile({
      profileKey: deriveProfileKey(alice.historyKey),
      ownerId: aliceId,
      name: "Old",
      about: "",
    });
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({ version: "1", blob: current }),
        getProfiles: async () => ({ items: [], nextAfter: null }),
        putProfile: async () => {
          throw new TypeError("offline");
        },
      },
    );
    await load(controller);
    expect(await controller.saveOwnProfile("Updated")).toEqual({
      ok: false,
      error: "server_unavailable",
    });
    controller.stop();
  });

  it("re-reads a newer remote profile received during a local write", async () => {
    const remote = encryptProfile({
      profileKey: deriveProfileKey(alice.historyKey),
      ownerId: aliceId,
      name: "Remote v3",
      about: "remote",
    });
    const initial = encryptProfile({
      profileKey: deriveProfileKey(alice.historyKey),
      ownerId: aliceId,
      name: "Initial",
      about: "",
    });
    let reads = 0;
    let releasePut!: (value: { version: string }) => void;
    let putStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      putStarted = resolve;
    });
    const write = new Promise<{ version: string }>((resolve) => {
      releasePut = resolve;
    });
    let remoteApplied!: () => void;
    const applied = new Promise<void>((resolve) => {
      remoteApplied = resolve;
    });
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () =>
          ++reads === 1
            ? { version: "1", blob: initial }
            : { version: "3", blob: remote },
        getProfiles: async () => ({ items: [], nextAfter: null }),
        putProfile: async () => {
          putStarted();
          return write;
        },
        onChange: (state) => {
          if (state.ownProfile?.name === "Remote v3") remoteApplied();
        },
      },
    );
    await load(controller);
    const save = controller.saveOwnProfile("Local v2");
    await started;
    await deliverFrame(controller, {
      type: "profile_updated",
      owner: aliceId,
      version: "3",
    });
    releasePut({ version: "2" });
    expect(await save).toEqual({ ok: true });
    await applied;
    expect(controller.getSnapshot().ownProfile?.name).toBe("Remote v3");
    expect(reads).toBe(2);
    controller.stop();
  });

  it("shares only for a brand new chat, not an existing or selected chat", async () => {
    const putProfileShare = vi.fn<
      NonNullable<ChatControllerDependencies["putProfileShare"]>
    >(async () => ({ created: true }));
    const controller = contactController(
      {},
      {},
      {
        putProfileShare,
        getConversations: async () => ({
          conversations: [
            {
              peerId: charlieId,
              lastSeq: "0",
              unreadCount: 0,
              lastCreatedAt: future(),
            },
          ],
          cleared: [],
        }),
        getHistory: async () => ({ hasMore: false, messages: [] }),
      },
    );
    await load(controller);
    await (
      controller as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token");
    await controller.openChat(bobId);
    await waitFor(() => putProfileShare.mock.calls.length === 1);
    expect(putProfileShare.mock.calls[0]?.[1]).toBe(bobId);
    await controller.openChat(charlieId);
    await waitFor(() => controller.getSnapshot().activePeer === charlieId);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(putProfileShare).toHaveBeenCalledTimes(1);
    controller.selectChat(bobId);
    await waitFor(() => controller.getSnapshot().activePeer === bobId);
    controller.selectChat(charlieId);
    await waitFor(() => controller.getSnapshot().activePeer === charlieId);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(putProfileShare).toHaveBeenCalledTimes(1);
    controller.stop();
  });

  it("returns profile_not_loaded before the profile is loaded", async () => {
    const putProfile = vi.fn(async () => ({ version: "2" }));
    const controller = contactController({}, {}, { putProfile });
    expect(await controller.saveOwnProfile("Alice")).toEqual({
      ok: false,
      error: "profile_not_loaded",
    });
    expect(putProfile).not.toHaveBeenCalled();
    controller.stop();
  });

  it("reloadProfiles retries a failed initial load", async () => {
    let fail = true;
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => {
          if (fail) throw new ApiError(500, "failed");
          return {
            version: "1",
            blob: encryptProfile({
              profileKey: deriveProfileKey(alice.historyKey),
              ownerId: aliceId,
              name: "Alice",
              about: "",
            }),
          };
        },
        getProfiles: async () => ({ items: [], nextAfter: null }),
      },
    );
    await load(controller);
    expect(controller.getSnapshot().ownProfileReady).toBe(false);
    expect(await controller.saveOwnProfile("Alice")).toEqual({
      ok: false,
      error: "profile_not_loaded",
    });
    fail = false;
    await controller.reloadProfiles();
    expect(controller.getSnapshot()).toMatchObject({
      ownProfileReady: true,
      ownProfile: { name: "Alice", about: "" },
    });
    controller.stop();
  });

  it("never removes peer profiles that disappear from a later load", async () => {
    const peer = profileFixture(bob, bobId, alice, aliceId, "Bob", "", "1");
    let calls = 0;
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({ version: "0", blob: null }),
        getProfiles: async () =>
          ++calls === 1
            ? { items: [peer], nextAfter: null }
            : { items: [], nextAfter: null },
      },
    );
    await load(controller);
    await controller.reloadProfiles();
    expect(controller.getSnapshot().peerProfiles[bobId]).toEqual({
      name: "Bob",
      about: "",
    });
    controller.stop();
  });

  it("shares the profile key once after sendText and the wrap opens for the peer", async () => {
    const putProfileShare = vi.fn<
      NonNullable<ChatControllerDependencies["putProfileShare"]>
    >(async () => ({ created: true }));
    const f = makeController({
      initialSession: session("profile-share"),
      getHistory: async () => ({ hasMore: false, messages: [] }),
    });
    const ctrl = f.controller as unknown as {
      deps: ChatControllerDependencies;
    };
    ctrl.deps.putProfileShare = putProfileShare;
    await f.controller.openChat(bobId);
    await f.controller.sendText("hi");
    await waitFor(() => putProfileShare.mock.calls.length === 1);
    const wrap = putProfileShare.mock.calls[0]![2];
    expect(putProfileShare.mock.calls[0]![1]).toBe(bobId);
    const unwrapped = unwrapProfileKey({
      recipientEncryptionPrivateKey: bob.encryption.privateKey,
      ownerEncryptionPublicKey: alice.encryption.publicKey,
      ownerId: aliceId,
      recipientId: bobId,
      wrap,
    });
    expect(bytesToHex(unwrapped)).toBe(
      bytesToHex(deriveProfileKey(alice.historyKey)),
    );
    await f.controller.sendText("again");
    await waitFor(
      () =>
        f.controller.getSnapshot().chats.find((c) => c.peerId === bobId)
          ?.messages.length === 2,
    );
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(putProfileShare).toHaveBeenCalledTimes(1);
    f.controller.stop();
  });

  it("does not share when sending to saved messages", async () => {
    const putProfileShare = vi.fn<
      NonNullable<ChatControllerDependencies["putProfileShare"]>
    >(async () => ({ created: true }));
    const f = makeController({
      initialSession: session("saved-profile"),
      getHistory: async () => ({ hasMore: false, messages: [] }),
    });
    (
      f.controller as unknown as { deps: ChatControllerDependencies }
    ).deps.putProfileShare = putProfileShare;
    await f.controller.openChat(aliceId);
    await f.controller.sendText("saved");
    await waitFor(
      () =>
        f.controller.getSnapshot().chats.find((c) => c.peerId === aliceId)
          ?.messages.length === 1,
    );
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(putProfileShare).not.toHaveBeenCalled();
    f.controller.stop();
  });

  it("does not mark a peer shared when the share request fails", async () => {
    const putProfileShare = vi
      .fn<NonNullable<ChatControllerDependencies["putProfileShare"]>>()
      .mockRejectedValueOnce(new ApiError(500, "failed"))
      .mockResolvedValue({ created: true });
    const f = makeController({
      initialSession: session("retry-profile-share"),
      getHistory: async () => ({ hasMore: false, messages: [] }),
    });
    (
      f.controller as unknown as { deps: ChatControllerDependencies }
    ).deps.putProfileShare = putProfileShare;
    await f.controller.openChat(bobId);
    await waitFor(() => putProfileShare.mock.calls.length === 1);
    expect(f.controller.getSnapshot().error).toBe("");
    await f.controller.sendText("retry");
    await waitFor(() => putProfileShare.mock.calls.length === 2);
    await f.controller.sendText("done");
    await waitFor(
      () =>
        f.controller.getSnapshot().chats.find((c) => c.peerId === bobId)
          ?.messages.length === 2,
    );
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(putProfileShare).toHaveBeenCalledTimes(2);
    f.controller.stop();
  });

  it("shares after a successful addContact and not after a failed one", async () => {
    const putProfileShare = vi.fn<
      NonNullable<ChatControllerDependencies["putProfileShare"]>
    >(async () => ({ created: true }));
    const controller = contactController({}, {}, { putProfileShare });
    await loadContactBook(controller);
    expect(await controller.addContact(bobId, "Bob")).toEqual({ ok: true });
    await waitFor(() => putProfileShare.mock.calls.length === 1);
    expect(putProfileShare.mock.calls[0]![1]).toBe(bobId);
    expect(await controller.addContact(bobId, "Bob")).toEqual({
      ok: false,
      error: "already_contact",
    });
    expect(await controller.addContact("bad", "Bad")).toMatchObject({
      ok: false,
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(putProfileShare).toHaveBeenCalledTimes(1);
    controller.stop();
  });

  it("refreshes the own profile after a newer own profile_updated frame", async () => {
    let reads = 0;
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => {
          reads++;
          const name = reads === 1 ? "Initial" : "Updated";
          return {
            version: String(reads),
            blob: encryptProfile({
              profileKey: deriveProfileKey(alice.historyKey),
              ownerId: aliceId,
              name,
              about: "",
            }),
          };
        },
        getProfiles: async () => ({ items: [], nextAfter: null }),
      },
    );
    await load(controller);
    await deliverFrame(controller, {
      type: "profile_updated",
      owner: aliceId,
      version: "2",
    });
    await waitFor(
      () => controller.getSnapshot().ownProfile?.name === "Updated",
    );
    expect(reads).toBe(2);
    await deliverFrame(controller, {
      type: "profile_updated",
      owner: aliceId,
      version: "2",
    });
    await deliverFrame(controller, {
      type: "profile_updated",
      owner: aliceId,
      version: "1",
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(reads).toBe(2);
    controller.stop();
  });

  it("does not re-read after the frame of its own write", async () => {
    let reads = 0;
    let release!: (value: { version: string }) => void;
    let started!: () => void;
    const begin = new Promise<void>((resolve) => {
      started = resolve;
    });
    const write = new Promise<{ version: string }>((resolve) => {
      release = resolve;
    });
    const initial = encryptProfile({
      profileKey: deriveProfileKey(alice.historyKey),
      ownerId: aliceId,
      name: "Initial",
      about: "",
    });
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => {
          reads++;
          return { version: "1", blob: initial };
        },
        getProfiles: async () => ({ items: [], nextAfter: null }),
        putProfile: async () => {
          started();
          return write;
        },
      },
    );
    await load(controller);
    const saving = controller.saveOwnProfile("Local v2");
    await begin;
    await deliverFrame(controller, {
      type: "profile_updated",
      owner: aliceId,
      version: "2",
    });
    release({ version: "2" });
    expect(await saving).toEqual({ ok: true });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(reads).toBe(1);
    expect(controller.getSnapshot().ownProfile).toEqual({
      name: "Local v2",
      about: "",
    });
    controller.stop();
  });

  it("reloads profiles on reconnect but not on first connect", async () => {
    vi.stubGlobal("window", {});
    let ownReads = 0;
    let peerReads = 0;
    const ownBlob = (name: string) =>
      encryptProfile({
        profileKey: deriveProfileKey(alice.historyKey),
        ownerId: aliceId,
        name,
        about: "",
      });
    const oldPeer = profileFixture(
      bob,
      bobId,
      alice,
      aliceId,
      "Old Bob",
      "",
      "1",
    );
    const newPeer = profileFixture(
      bob,
      bobId,
      alice,
      aliceId,
      "New Bob",
      "",
      "2",
    );
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({
          version: String(++ownReads),
          blob: ownBlob(ownReads === 1 ? "Alice" : "Alice updated"),
        }),
        getProfiles: async () => ({
          items: [++peerReads === 1 ? oldPeer : newPeer],
          nextAfter: null,
        }),
      },
    );
    const internals = controller as unknown as {
      conversationsLoaded: boolean;
      contactsLoaded: boolean;
      outboxLoaded: boolean;
      connection: { handlers: { onState(state: "connected"): void } };
    };
    internals.conversationsLoaded =
      internals.contactsLoaded =
      internals.outboxLoaded =
        true;
    await load(controller);
    internals.connection.handlers.onState("connected");
    await Promise.resolve();
    expect(ownReads).toBe(1);
    expect(peerReads).toBe(1);
    internals.connection.handlers.onState("connected");
    await waitFor(
      () =>
        controller.getSnapshot().ownProfile?.name === "Alice updated" &&
        controller.getSnapshot().peerProfiles[bobId]?.name === "New Bob",
    );
    expect(ownReads).toBe(2);
    expect(peerReads).toBe(2);
    controller.stop();
  });

  it("gives up after repeated version conflicts", async () => {
    const putProfile = vi.fn(async () => {
      throw new ApiError(409, "version_conflict", { version: "2" });
    });
    const initial = encryptProfile({
      profileKey: deriveProfileKey(alice.historyKey),
      ownerId: aliceId,
      name: "Initial",
      about: "",
    });
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({ version: "1", blob: initial }),
        getProfiles: async () => ({ items: [], nextAfter: null }),
        putProfile,
      },
    );
    await load(controller);
    expect(await controller.saveOwnProfile("Alice")).toEqual({
      ok: false,
      error: "save_failed",
    });
    expect(putProfile).toHaveBeenCalledTimes(3);
    controller.stop();
  });

  it("ignores missing or failing peer profile reads silently", async () => {
    const getPeerProfile = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(404, "not_found"))
      .mockRejectedValueOnce(new TypeError("offline"));
    const controller = contactController({}, {}, { getPeerProfile });
    await deliverFrame(controller, {
      type: "profile_updated",
      owner: bobId,
      version: "2",
    });
    await waitFor(() => getPeerProfile.mock.calls.length === 1);
    await deliverFrame(controller, {
      type: "profile_updated",
      owner: bobId,
      version: "3",
    });
    await waitFor(() => getPeerProfile.mock.calls.length === 2);
    expect(controller.getSnapshot().peerProfiles).toEqual({});
    expect(controller.getSnapshot().error).toBe("");
    controller.stop();
  });

  it("does not touch the console while loading, saving and sharing", async () => {
    const spies = ["log", "warn", "error", "info", "debug"].map((name) =>
      vi.spyOn(console, name as "log").mockImplementation(() => {}),
    );
    const controller = contactController(
      {},
      {},
      {
        getProfile: async () => ({ version: "0", blob: null }),
        getProfiles: async () => ({ items: [], nextAfter: null }),
        putProfile: async () => ({ version: "1" }),
        putProfileShare: async () => ({ created: true }),
      },
    );
    try {
      await load(controller);
      await controller.saveOwnProfile("Alice");
      await deliverFrame(controller, {
        type: "profile_updated",
        owner: bobId,
        version: "1",
      });
      await waitFor(
        () =>
          controller.getSnapshot().peerProfiles[bobId] !== undefined ||
          !controller.getSnapshot().error,
      );
      await controller.openChat(bobId);
      await waitFor(() =>
        (
          controller as unknown as { profileShared: Set<string> }
        ).profileShared.has(bobId),
      );
      expect(spies.every((spy) => spy.mock.calls.length === 0)).toBe(true);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
      controller.stop();
    }
  });
  it("runs authorized requests with the current session token", async () => {
    const f = makeController({ initialSession: session("current-token") });
    await expect(
      f.controller.runAuthorized(async (token) => token),
    ).resolves.toBe("current-token");
  });

  it("retries an authorized request with a refreshed session after a 401", async () => {
    const tokens: string[] = [];
    const f = makeController({ initialSession: session("old-token") });
    const result = await f.controller.runAuthorized(async (token) => {
      tokens.push(token);
      if (tokens.length === 1) throw new ApiError(401, "unauthorized");
      return token;
    });
    expect(tokens).toEqual(["old-token", "token-1"]);
    expect(result).toBe("token-1");
    expect(f.getLoginCount()).toBe(1);
  });
});

describe("account loading recovery", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("continues loading conversations when outbox listing stalls", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const getConversations = vi.fn(async () => ({
      conversations: [{ peerId: bobId, lastSeq: "0", lastCreatedAt: future() }],
    }));
    const controller = new ChatController(alice, aliceId, session("token"), {
      outbox: {
        list: () => new Promise(() => undefined),
        put: async () => undefined,
        remove: async () => undefined,
        clear: async () => undefined,
      },
      getConversations,
      getContacts: async () => ({ version: "0", blob: null }),
    });
    controller.start();
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.runAllTicks();
    expect(getConversations).toHaveBeenCalled();
    expect(
      controller.getSnapshot().chats.some((chat) => chat.peerId === bobId),
    ).toBe(true);
    controller.stop();
  });

  it("retries ensureSession errors that are not classified as retryable", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    let logins = 0;
    const controller = new ChatController(alice, aliceId, null, {
      login: async () => {
        if (++logins === 1) throw new Error("temporary session failure");
        return session("token");
      },
      getConversations: async () => ({
        conversations: [
          { peerId: bobId, lastSeq: "0", lastCreatedAt: future() },
        ],
      }),
      getContacts: async () => ({ version: "0", blob: null }),
    });
    controller.start();
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.runAllTicks();
    expect(
      controller.getSnapshot().chats.some((chat) => chat.peerId === bobId),
    ).toBe(true);
    controller.stop();
  });
});

describe("account loading watchdog", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("retries stalled account loading after twenty seconds", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    let reads = 0;
    const controller = new ChatController(alice, aliceId, session("token"), {
      outbox: {
        list: async () => [],
        put: async () => undefined,
        remove: async () => undefined,
        clear: async () => undefined,
      },
      getConversations: async () => {
        if (++reads === 1) return new Promise(() => undefined);
        return {
          conversations: [
            { peerId: bobId, lastSeq: "0", lastCreatedAt: future() },
          ],
        };
      },
      getContacts: async () => ({ version: "0", blob: null }),
    });
    controller.start();
    const internals = controller as unknown as {
      connection: { handlers: { onState(state: "connected"): void } };
    };
    internals.connection.handlers.onState("connected");
    await vi.advanceTimersByTimeAsync(20_000);
    await vi.runAllTicks();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(
      controller.getSnapshot().chats.some((chat) => chat.peerId === bobId),
    ).toBe(true);
    const stoppedReads = reads;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads).toBe(stoppedReads);
    controller.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads).toBe(stoppedReads);
  });

  it("retries failed conversations after an in-flight contacts load", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    let finishContacts!: (value: { version: string; blob: null }) => void;
    const getConversations = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(0, "network_timeout"))
      .mockResolvedValue({
        conversations: [
          { peerId: bobId, lastSeq: "0", lastCreatedAt: future() },
        ],
      });
    const getContacts = vi.fn(
      () =>
        new Promise<{ version: string; blob: null }>((resolve) => {
          finishContacts = resolve;
        }),
    );
    const controller = new ChatController(alice, aliceId, session("token"), {
      outbox: {
        list: async () => [],
        put: async () => undefined,
        remove: async () => undefined,
        clear: async () => undefined,
      },
      getConversations,
      getContacts,
    });
    controller.start();
    const internals = controller as unknown as {
      connection: { handlers: { onState(state: "connected"): void } };
    };
    internals.connection.handlers.onState("connected");
    await vi.advanceTimersByTimeAsync(0);
    expect(getContacts).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getConversations).toHaveBeenCalledTimes(1);
    finishContacts({ version: "0", blob: null });
    await vi.runAllTicks();
    await vi.waitFor(() => {
      expect(getConversations).toHaveBeenCalledTimes(2);
      expect(
        controller.getSnapshot().chats.some((chat) => chat.peerId === bobId),
      ).toBe(true);
    });
    expect(getContacts).toHaveBeenCalledTimes(1);
    controller.stop();
  });
});

it("unpauses sending when flushing a stalled outbox times out", async () => {
  vi.useFakeTimers();
  const controller = new ChatController(alice, aliceId, session("token"), {
    outbox: {
      list: () => new Promise(() => undefined),
      put: async () => undefined,
      remove: async () => undefined,
      clear: async () => undefined,
    },
  });
  const internals = controller as unknown as {
    flushOutbox(): Promise<void>;
    connection: { setSendingPaused: (paused: boolean) => void };
  };
  const setSendingPaused = vi.spyOn(internals.connection, "setSendingPaused");
  const flushing = internals.flushOutbox();
  await vi.advanceTimersByTimeAsync(4_000);
  await flushing;
  expect(setSendingPaused).toHaveBeenCalledWith(false);
  controller.stop();
  vi.useRealTimers();
});

it("treats AbortError as a retryable account error", () => {
  const controller = new ChatController(alice, aliceId, session("token"));
  const isRetryable = (
    controller as unknown as {
      isRetryableAccountError(error: unknown): boolean;
    }
  ).isRetryableAccountError;
  expect(
    isRetryable.call(controller, new DOMException("aborted", "AbortError")),
  ).toBe(true);
  controller.stop();
});

it("clears the watchdog when stopped during stalled loading", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", {});
  let reads = 0;
  const controller = new ChatController(alice, aliceId, session("token"), {
    outbox: {
      list: async () => [],
      put: async () => undefined,
      remove: async () => undefined,
      clear: async () => undefined,
    },
    getConversations: async () => {
      reads++;
      return new Promise(() => undefined);
    },
    getContacts: async () => ({ version: "0", blob: null }),
  });
  controller.start();
  const internals = controller as unknown as {
    connection: { handlers: { onState(state: "connected"): void } };
  };
  internals.connection.handlers.onState("connected");
  controller.stop();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(reads).toBe(1);
});
