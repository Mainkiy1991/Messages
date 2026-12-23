import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bytesToHex,
  deriveKeys,
  encryptTextMessage,
  newReplayMessageId,
  signKeyBinding,
} from "@messages/crypto";
import { ApiError, type UserKeys } from "./api.js";
import {
  ChatController,
  type ChatControllerDependencies,
} from "./chat-controller.js";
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
const userKeys = (keys: typeof alice): UserKeys => ({
  userId: bytesToHex(keys.identity.publicKey),
  encryptionPublicKey: bytesToHex(keys.encryption.publicKey),
  keyBindingSignature: bytesToHex(
    signKeyBinding(keys.identity.privateKey, keys.encryption.publicKey),
  ),
});

class TestSocket extends EventTarget {
  sent: string[] = [];
  send(frame: string) {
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

async function authenticate(socket: TestSocket) {
  socket.open();
  socket.frame({ type: "auth_ok", userId: aliceId });
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function makeController(
  options: {
    getConversations?: ChatControllerDependencies["getConversations"];
    getContacts?: ChatControllerDependencies["getContacts"];
    getHistory?: ChatControllerDependencies["getHistory"];
    getHistoryChangedAfter?: ChatControllerDependencies["getHistoryChangedAfter"];
    hideMessages?: ChatControllerDependencies["hideMessages"];
  } = {},
) {
  const sockets: TestSocket[] = [];
  const controller = new ChatController(alice, aliceId, session("token-a"), {
    fetcher: (async () => {
      throw new TypeError("Unexpected network call");
    }) as typeof fetch,
    login: async () => session("token-a"),
    fetchPeerKeys: async (peerId) => {
      if (peerId === bobId) return userKeys(bob);
      if (peerId === charlieId) return userKeys(charlie);
      if (peerId === aliceId) return userKeys(alice);
      throw new ApiError(404, "not_found");
    },
    socketFactory: () => {
      const socket = new TestSocket();
      sockets.push(socket);
      return socket;
    },
    getConversations: options.getConversations,
    getContacts: options.getContacts,
    getHistory: options.getHistory,
    getHistoryChangedAfter: options.getHistoryChangedAfter,
    hideMessages: options.hideMessages,
  });
  return { controller, sockets };
}

const sentAt = 1_700_000_000_000;
const rowTime = (offset = 0) => new Date(sentAt + offset).toISOString();
const fromBob = (text: string) =>
  encryptTextMessage({
    senderEncryptionPrivateKey: bob.encryption.privateKey,
    recipientEncryptionPublicKey: alice.encryption.publicKey,
    senderId: bobId,
    recipientId: aliceId,
    text,
    sentAt,
    messageId: newReplayMessageId(),
  });
const fromCharlie = (text: string) =>
  encryptTextMessage({
    senderEncryptionPrivateKey: charlie.encryption.privateKey,
    recipientEncryptionPublicKey: alice.encryption.publicKey,
    senderId: charlieId,
    recipientId: aliceId,
    text,
    sentAt,
    messageId: newReplayMessageId(),
  });
const chatOf = (f: { controller: ChatController }, peerId: string) =>
  f.controller.getSnapshot().chats.find((chat) => chat.peerId === peerId);
const knownSeq = (
  f: { controller: ChatController },
  peerId: string,
): string | undefined =>
  (
    f.controller as unknown as {
      knownChangeSeqs: Map<string, string>;
    }
  ).knownChangeSeqs.get(peerId);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
async function connected(options: Parameters<typeof makeController>[0] = {}) {
  const f = makeController(options);
  f.controller.start();
  await waitFor(() => f.sockets.length === 1);
  await authenticate(f.sockets[0]!);
  return f;
}
const deliver = (
  f: { sockets: TestSocket[] },
  row: {
    id: string;
    seq?: string;
    ciphertext: string;
    from?: string;
    createdAt?: string;
  },
) =>
  f.sockets[0]!.frame({
    type: "message",
    id: row.id,
    from: row.from ?? bobId,
    ...(row.seq === undefined ? {} : { seq: row.seq }),
    ciphertext: row.ciphertext,
    createdAt: row.createdAt ?? rowTime(Number(row.seq ?? 0) * 500),
  });
const hiddenFrame = (
  f: { sockets: TestSocket[] },
  row: { ids?: unknown; changeSeq?: unknown },
) => f.sockets[0]!.frame({ type: "messages_hidden", ...row });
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
const emptyHistory = async () => ({
  hasMore: false,
  peerReadUpToSeq: null,
  messages: [],
});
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

describe("ChatController hides incoming messages", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("hides only incoming rows and releases unread marks", async () => {
    const calls: Array<{ ids: string[]; token: string }> = [];
    const responses = [
      { hidden: 1, changeSeq: "150" },
      { hidden: 1, changeSeq: "160" },
    ];
    const f = await connected({
      hideMessages: async (ids, token) => {
        calls.push({ ids, token });
        return responses.shift()!;
      },
      getHistory: emptyHistory,
    });
    await f.controller.openChat(bobId);
    const own = await sendFromAlice(f, bobId, "mine", {
      id: "out-1",
      seq: "1",
    });
    f.controller.openChat(charlieId);
    await waitFor(() => chatOf(f, charlieId)?.messages !== undefined);
    deliver(f, { id: "in-1", seq: "2", ciphertext: fromBob("first") });
    deliver(f, { id: "in-2", seq: "3", ciphertext: fromBob("second") });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 3);
    expect(chatOf(f, bobId)!.unreadCount).toBe(2);
    expect(own.direction).toBe("out");

    expect(await f.controller.hideMessages(bobId, ["in-1"])).toEqual({
      ok: true,
    });
    expect(calls).toEqual([{ ids: ["in-1"], token: "token-a" }]);
    expect(chatOf(f, bobId)!.messages.map((message) => message.id)).toEqual([
      "out-1",
      "in-2",
    ]);
    expect(chatOf(f, bobId)!.unreadCount).toBe(1);
    expect(knownSeq(f, bobId)).toBeUndefined();

    expect(await f.controller.hideMessages(bobId, ["in-2"])).toEqual({
      ok: true,
    });
    expect(chatOf(f, bobId)!.messages.map((message) => message.id)).toEqual([
      "out-1",
    ]);
    expect(chatOf(f, bobId)!.unreadCount).toBe(0);
    expect(knownSeq(f, bobId)).toBeUndefined();
    f.controller.stop();
  });

  it("keeps an emptied chat listed and openable after hiding all rows", async () => {
    const f = await connected({
      hideMessages: async () => ({ hidden: 1, changeSeq: "20" }),
      getHistory: emptyHistory,
    });
    await f.controller.openChat(bobId);
    deliver(f, { id: "in-1", seq: "1", ciphertext: fromBob("only") });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    expect(await f.controller.hideMessages(bobId, ["in-1"])).toEqual({
      ok: true,
    });
    expect(chatOf(f, bobId)!.messages).toEqual([]);
    expect(chatOf(f, bobId)!.unreadCount).toBe(0);
    await f.controller.openChat(bobId);
    expect(chatOf(f, bobId)).toBeDefined();
    expect(chatOf(f, bobId)!.messages).toEqual([]);
    f.controller.stop();
  });

  it("refuses own rows, unknown ids, duplicates, 101 ids and deleted rows", async () => {
    const sent: string[][] = [];
    const f = await connected({
      hideMessages: async (ids) => {
        sent.push(ids);
        return { hidden: 1, changeSeq: "5" };
      },
    });
    await f.controller.openChat(bobId);
    await sendFromAlice(f, bobId, "mine", { id: "out-1", seq: "1" });
    deliver(f, { id: "in-1", seq: "2", ciphertext: fromBob("incoming") });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 2);
    expect(await f.controller.hideMessages(bobId, ["out-1"])).toEqual({
      ok: false,
      error: "not_hideable",
    });
    expect(await f.controller.hideMessages(bobId, [])).toEqual({
      ok: false,
      error: "not_hideable",
    });
    expect(await f.controller.hideMessages(bobId, ["in-1", "in-1"])).toEqual({
      ok: false,
      error: "not_hideable",
    });
    expect(await f.controller.hideMessages(bobId, ["in-1", "row-404"])).toEqual(
      { ok: false, error: "unknown_message" },
    );
    expect(await f.controller.hideMessages(charlieId, ["in-1"])).toEqual({
      ok: false,
      error: "unknown_message",
    });
    const hundredOne = Array.from({ length: 101 }, (_, index) => `id-${index}`);
    expect(await f.controller.hideMessages(bobId, hundredOne)).toEqual({
      ok: false,
      error: "not_hideable",
    });
    erasedFrame(f, {
      id: "in-1",
      from: bobId,
      to: aliceId,
      seq: "2",
      changeSeq: "10",
    });
    await waitFor(
      () =>
        chatOf(f, bobId)!.messages.find((message) => message.id === "in-1")
          ?.deleted === true,
    );
    expect(await f.controller.hideMessages(bobId, ["in-1"])).toEqual({
      ok: false,
      error: "not_hideable",
    });
    expect(sent).toEqual([]);
    f.controller.stop();
  });

  it("refuses a hide without a sequence on the row", async () => {
    const sent: string[][] = [];
    const f = await connected({
      hideMessages: async (ids) => {
        sent.push(ids);
        return { hidden: 1, changeSeq: "5" };
      },
    });
    await f.controller.openChat(bobId);
    deliver(f, { id: "in-1", ciphertext: fromBob("no sequence") });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    expect(await f.controller.hideMessages(bobId, ["in-1"])).toEqual({
      ok: false,
      error: "not_hideable",
    });
    expect(sent).toEqual([]);
    f.controller.stop();
  });

  it("refuses to hide in the saved chat even with an incoming row", async () => {
    const sent: string[][] = [];
    const f = await connected({
      hideMessages: async (ids) => {
        sent.push(ids);
        return { hidden: 1, changeSeq: "9" };
      },
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          {
            id: "note-in",
            seq: "1",
            direction: "in" as const,
            clientMsgId: "aa".repeat(16),
            payload: encryptTextMessage({
              senderEncryptionPrivateKey: alice.encryption.privateKey,
              recipientEncryptionPublicKey: alice.encryption.publicKey,
              senderId: aliceId,
              recipientId: aliceId,
              text: "to self",
              sentAt,
              messageId: newReplayMessageId(),
            }),
            createdAt: rowTime(),
            deliveredAt: null,
          },
        ],
      }),
    });
    await f.controller.openChat(aliceId);
    await waitFor(
      () =>
        chatOf(f, aliceId)?.historyLoaded === true &&
        chatOf(f, aliceId)?.messages.length === 1,
    );
    expect(await f.controller.hideMessages(aliceId, ["note-in"])).toEqual({
      ok: false,
      error: "not_hideable",
    });
    expect(sent).toEqual([]);
    f.controller.stop();
  });

  it("keeps the feed and unread count when the hide request fails", async () => {
    const failures: unknown[] = [];
    const f = await connected({
      hideMessages: async () => {
        const failure = failures.shift();
        if (failure) throw failure;
        return { hidden: 1, changeSeq: "5" };
      },
    });
    await f.controller.openChat(bobId);
    await sendFromAlice(f, bobId, "mine", { id: "out-1", seq: "1" });
    f.controller.openChat(charlieId);
    await waitFor(() => chatOf(f, charlieId)?.messages !== undefined);
    deliver(f, { id: "in-1", seq: "2", ciphertext: fromBob("first") });
    deliver(f, { id: "in-2", seq: "3", ciphertext: fromBob("second") });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 3);
    expect(chatOf(f, bobId)!.unreadCount).toBe(2);
    failures.push(new TypeError("Network unavailable"));
    expect(await f.controller.hideMessages(bobId, ["in-1"])).toEqual({
      ok: false,
      error: "server_unavailable",
    });
    failures.push(new ApiError(503, "service_unavailable"));
    expect(await f.controller.hideMessages(bobId, ["in-1", "in-2"])).toEqual({
      ok: false,
      error: "server_unavailable",
    });
    failures.push(new ApiError(400, "invalid_request"));
    expect(await f.controller.hideMessages(bobId, ["in-1"])).toEqual({
      ok: false,
      error: "send_failed",
    });
    expect(chatOf(f, bobId)!.messages.map((message) => message.id)).toEqual([
      "out-1",
      "in-1",
      "in-2",
    ]);
    expect(chatOf(f, bobId)!.unreadCount).toBe(2);
    expect(knownSeq(f, bobId)).toBeUndefined();
    f.controller.stop();
  });

  it("rejects a parallel hide of the same row while the first is in flight", async () => {
    let started = false;
    let release:
      ((value: { hidden: number; changeSeq: string }) => void) | undefined;
    const f = await connected({
      hideMessages: () => {
        started = true;
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    });
    await f.controller.openChat(bobId);
    deliver(f, { id: "in-1", seq: "1", ciphertext: fromBob("once") });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    const first = f.controller.hideMessages(bobId, ["in-1"]);
    await waitFor(() => started);
    expect(await f.controller.hideMessages(bobId, ["in-1"])).toEqual({
      ok: false,
      error: "hide_pending",
    });
    release!({ hidden: 1, changeSeq: "7" });
    expect(await first).toEqual({ ok: true });
    expect(chatOf(f, bobId)!.messages).toEqual([]);
    f.controller.stop();
  });

  it("removes rows on the messages_hidden frame across chats without a stub", async () => {
    const f = await connected();
    await f.controller.openChat(bobId);
    f.controller.openChat(charlieId);
    await waitFor(() => chatOf(f, charlieId)?.messages !== undefined);
    deliver(f, { id: "b-in", seq: "1", ciphertext: fromBob("from bob") });
    deliver(f, {
      id: "c-in",
      seq: "1",
      from: charlieId,
      ciphertext: fromCharlie("from charlie"),
    });
    await waitFor(
      () =>
        chatOf(f, bobId)?.messages.length === 1 &&
        chatOf(f, charlieId)?.messages.length === 1,
    );
    expect(chatOf(f, bobId)!.unreadCount).toBe(1);

    hiddenFrame(f, {
      ids: ["b-in", "c-in", "unknown-id"],
      changeSeq: "321",
    });
    await waitFor(
      () =>
        chatOf(f, bobId)?.messages.length === 0 &&
        chatOf(f, charlieId)?.messages.length === 0,
    );
    expect(chatOf(f, bobId)!.messages).toEqual([]);
    expect(chatOf(f, charlieId)!.messages).toEqual([]);
    expect(chatOf(f, bobId)!.unreadCount).toBe(0);
    expect(knownSeq(f, bobId)).toBeUndefined();
    expect(knownSeq(f, charlieId)).toBeUndefined();

    /* An unknown id changes nothing and does not move the change number. */
    deliver(f, {
      id: "b-2",
      seq: "2",
      from: charlieId,
      ciphertext: fromCharlie("stays"),
    });
    await waitFor(() => chatOf(f, charlieId)?.messages.length === 1);
    const knownBefore = knownSeq(f, charlieId);
    hiddenFrame(f, { ids: ["missing-row"], changeSeq: "999" });
    await settle();
    expect(chatOf(f, charlieId)!.messages.map((message) => message.id)).toEqual(
      ["b-2"],
    );
    expect(knownSeq(f, charlieId)).toBe(knownBefore);

    /* Crooked frames are ignored. */
    for (const bad of [
      { ids: "b-2", changeSeq: "500" },
      { ids: ["b-2"], changeSeq: "abc" },
      { ids: [1], changeSeq: "500" },
      { ids: [], changeSeq: "500" },
      { changeSeq: "500" },
      { ids: ["b-2"], changeSeq: 5 },
      { ids: Array.from({ length: 101 }, () => "b-2"), changeSeq: "500" },
    ]) {
      hiddenFrame(f, bad);
      await settle();
      expect(
        chatOf(f, charlieId)!.messages.map((message) => message.id),
      ).toEqual(["b-2"]);
      expect(knownSeq(f, charlieId)).toBe(knownBefore);
    }
    f.controller.stop();
  });

  it("skips hidden rows of the first history page", async () => {
    const f = await connected({
      getHistory: async () => ({
        hasMore: false,
        peerReadUpToSeq: null,
        messages: [
          {
            id: "row-hidden",
            seq: "1",
            direction: "in" as const,
            clientMsgId: "aa".repeat(16),
            payload: "",
            createdAt: rowTime(),
            deliveredAt: null,
            changeSeq: "2",
            deleted: true,
            hidden: true,
          },
          {
            id: "row-visible",
            seq: "2",
            direction: "in" as const,
            clientMsgId: "bb".repeat(16),
            payload: fromBob("visible"),
            createdAt: rowTime(1000),
            deliveredAt: null,
            changeSeq: null,
            deleted: false,
            hidden: false,
          },
        ],
      }),
    });
    await f.controller.openChat(bobId);
    await waitFor(() => chatOf(f, bobId)?.historyLoaded === true);
    await settle();
    expect(chatOf(f, bobId)!.messages.map((message) => message.id)).toEqual([
      "row-visible",
    ]);
    expect(chatOf(f, bobId)!.messages[0]!.text).toBe("visible");
    expect(chatOf(f, bobId)!.messages[0]!.deleted).toBeUndefined();
    f.controller.stop();
  });

  it("removes a row from changedAfter when it became hidden", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const clientMsgId = "21".repeat(16);
    let lastChangeSeq = "300";
    const f = makeController({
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
            direction: "in" as const,
            clientMsgId,
            payload: fromBob("original"),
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
            direction: "in" as const,
            clientMsgId,
            payload: "",
            createdAt: rowTime(),
            deliveredAt: null,
            changeSeq: "350",
            deleted: true,
            hidden: true,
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
    lastChangeSeq = "350";
    const socket = f.sockets.at(-1)!;
    socket.close(1006);
    await vi.advanceTimersByTimeAsync(1500);
    await vi.advanceTimersByTimeAsync(0);
    f.sockets.at(-1)!.open();
    f.sockets.at(-1)!.frame({ type: "auth_ok" });
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(chatOf(f, bobId)?.messages).toEqual([]));
    expect(knownSeq(f, bobId)).toBe("350");
    f.controller.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not create a stub when message_deleted arrives for a hidden row", async () => {
    const f = await connected({
      hideMessages: async () => ({ hidden: 1, changeSeq: "40" }),
      getHistory: emptyHistory,
    });
    await f.controller.openChat(bobId);
    deliver(f, { id: "row-1", seq: "1", ciphertext: fromBob("hidden") });
    await waitFor(() => chatOf(f, bobId)?.messages.length === 1);
    expect(await f.controller.hideMessages(bobId, ["row-1"])).toEqual({
      ok: true,
    });
    expect(chatOf(f, bobId)!.messages).toEqual([]);
    erasedFrame(f, {
      id: "row-1",
      from: bobId,
      to: aliceId,
      seq: "1",
      changeSeq: "41",
    });
    await settle();
    expect(chatOf(f, bobId)!.messages).toEqual([]);
    expect(
      f.controller.getSnapshot().chats.some((chat) => chat.peerId === bobId),
    ).toBe(true);
    expect(knownSeq(f, bobId)).toBeUndefined();
    f.controller.stop();
  });
});
