import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bytesToHex,
  decryptCallSignal,
  decryptHistoryEntry,
  decryptTextMessage,
  deriveKeys,
  encryptCallSignal,
  encryptTextMessage,
  signKeyBinding,
} from "@messages/crypto";
import { ApiError, type UserKeys } from "./api.js";
import { ChatController } from "./chat-controller.js";
import type { OutgoingFrame } from "./websocket.js";
import type { ServerSession } from "../session.js";

const alice = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);
const bob = deriveKeys(
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
);
const aliceId = bytesToHex(alice.identity.publicKey),
  bobId = bytesToHex(bob.identity.publicKey);
const userKeys = (k: typeof alice): UserKeys => ({
  userId: bytesToHex(k.identity.publicKey),
  encryptionPublicKey: bytesToHex(k.encryption.publicKey),
  keyBindingSignature: bytesToHex(
    signKeyBinding(k.identity.privateKey, k.encryption.publicKey),
  ),
});
const session: ServerSession = {
  token: "test-token",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  userId: aliceId,
};
class TestSocket extends EventTarget {
  sent: string[] = [];
  send(x: string) {
    this.sent.push(x);
  }
  close() {
    this.dispatchEvent(new Event("close"));
  }
  open() {
    this.dispatchEvent(new Event("open"));
  }
  frame(x: unknown) {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(x) }),
    );
  }
  decoded() {
    return this.sent.map((x) => JSON.parse(x) as Record<string, unknown>);
  }
}
function makeController(
  callMedia?: {
    getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>;
    createPeerConnection?: (config: RTCConfiguration) => RTCPeerConnection;
  },
  pageWindow?: Pick<Window, "addEventListener" | "removeEventListener">,
) {
  const socket = new TestSocket();
  const keyCalls: string[] = [];
  const controller = new ChatController(alice, aliceId, session, {
    login: async () => session,
    fetchPeerKeys: async (id) => {
      keyCalls.push(id);
      if (id === bobId) return userKeys(bob);
      throw new ApiError(404, "not_found");
    },
    socketFactory: () => socket,
    callMedia,
    pageWindow,
  });
  return { controller, socket, keyCalls };
}
async function authenticate(socket: TestSocket) {
  const previous = socket.sent.filter(
    (x) => (JSON.parse(x) as { type: string }).type === "auth",
  ).length;
  for (
    let i = 0;
    i < 100 &&
    socket.sent.filter(
      (x) => (JSON.parse(x) as { type: string }).type === "auth",
    ).length === previous;
    i++
  )
    await new Promise((r) => setTimeout(r, 1));
  socket.open();
  socket.frame({ type: "auth_ok", userId: aliceId });
  await new Promise((r) => setTimeout(r, 0));
}
const incoming = (callId = "0123456789abcdef0123456789abcdef") => {
  const sentAt = Date.now();
  return {
    type: "call_signal",
    kind: "invite",
    callId,
    from: bobId,
    counter: 0,
    sentAt,
    ciphertext: encryptCallSignal({
      senderEncryptionPrivateKey: bob.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: bobId,
      recipientId: aliceId,
      kind: "invite",
      callId,
      counter: 0,
      sentAt,
      plaintext: new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          type: "offer",
          sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
        }),
      ),
    }),
  };
};
const offerFrame = (callId: string) => {
  const frame = incoming(callId);
  const plaintext = new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      type: "offer",
      sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
    }),
  );
  return {
    ...frame,
    ciphertext: encryptCallSignal({
      senderEncryptionPrivateKey: bob.encryption.privateKey,
      recipientEncryptionPublicKey: alice.encryption.publicKey,
      senderId: bobId,
      recipientId: aliceId,
      kind: "invite",
      callId,
      counter: 0,
      sentAt: frame.sentAt,
      plaintext,
    }),
  };
};
describe("ChatController calls", () => {
  afterEach(() => {});
  it("notifies subscribed call listeners when an invite arrives", async () => {
    const f = makeController();
    const states: string[] = [];
    f.controller.subscribeCalls((state) => states.push(state.phase));
    f.controller.start();
    await authenticate(f.socket);
    f.socket.frame(incoming());
    await vi.waitFor(() => expect(states).toContain("incoming"));
    expect(states).toContain("incoming");
    f.controller.stop();
  });
  it("stops notifying a listener after unsubscribe", async () => {
    const f = makeController();
    const listener = vi.fn();
    const unsubscribe = f.controller.subscribeCalls(listener);
    unsubscribe();
    f.controller.start();
    await authenticate(f.socket);
    f.socket.frame(incoming());
    await vi.waitFor(() =>
      expect(f.controller.calls.getState().phase).toBe("incoming"),
    );
    expect(listener).not.toHaveBeenCalled();
    f.controller.stop();
  });
  it("isolates listener errors and clears listeners on stop", async () => {
    const f = makeController();
    const survivor = vi.fn();
    f.controller.subscribeCalls(() => {
      throw new Error("listener failure");
    });
    f.controller.subscribeCalls(survivor);
    f.controller.start();
    await authenticate(f.socket);
    expect(() => f.socket.frame(incoming())).not.toThrow();
    await vi.waitFor(() =>
      expect(f.controller.calls.getState().phase).toBe("incoming"),
    );
    expect(survivor).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "incoming" }),
    );
    f.controller.stop();
    survivor.mockClear();
    f.controller.start();
    await authenticate(f.socket);
    f.socket.frame(incoming("1123456789abcdef0123456789abcdef"));
    await vi.waitFor(() =>
      expect(f.controller.calls.getState().phase).toBe("incoming"),
    );
    expect(survivor).not.toHaveBeenCalledWith(
      expect.objectContaining({ phase: "incoming" }),
    );
    f.controller.stop();
  }, 15_000);
  it("exposes a call machine that sends an encrypted invite through the WebSocket", async () => {
    const f = makeController();
    f.controller.start();
    await authenticate(f.socket);
    const value = new Uint8Array([4, 5]);
    expect(await f.controller.calls.start(bobId, value)).toEqual({ ok: true });
    const frame = f.socket.decoded().find((x) => x.type === "call_signal")!;
    expect(frame).toMatchObject({ kind: "invite", to: bobId });
    expect(
      decryptCallSignal({
        recipientEncryptionPrivateKey: bob.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aliceId,
        recipientId: bobId,
        kind: "invite",
        callId: frame.callId as string,
        counter: 0,
        sentAt: frame.sentAt as number,
        ciphertext: frame.ciphertext as string,
      }),
    ).toEqual(value);
    f.controller.stop();
  });
  it("sends one call record to the call peer even when another chat is selected", async () => {
    const f = makeController();
    f.controller.start();
    await authenticate(f.socket);
    await f.controller.openChat(aliceId);
    // The call recipient is independent of the currently selected chat.
    expect(await f.controller.calls.start(bobId)).toEqual({ ok: true });
    expect(f.controller.calls.hangUp()).toBe(true);
    await vi.waitFor(() =>
      expect(
        f.controller.getSnapshot().chats.find((chat) => chat.peerId === bobId)
          ?.messages,
      ).toHaveLength(1),
    );
    const message = f.controller
      .getSnapshot()
      .chats.find((chat) => chat.peerId === bobId)!.messages[0]!;
    expect(message).toMatchObject({
      text: "📞",
      call: { kind: "audio", outcome: "missed" },
    });
    expect(
      f.socket.decoded().filter((frame) => frame.type === "send"),
    ).toHaveLength(1);
    const frame = message.frame!;
    expect(
      decryptTextMessage({
        recipientEncryptionPrivateKey: bob.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aliceId,
        recipientId: bobId,
        ciphertext: frame.ciphertext,
      }),
    ).toMatchObject({ call: { kind: "audio", outcome: "missed" }, text: "📞" });
    expect(
      decryptHistoryEntry({
        historyKey: alice.historyKey,
        clientMsgId: frame.clientMsgId,
        peerId: bobId,
        senderId: aliceId,
        entry: frame.senderCopy,
      }),
    ).toMatchObject({ call: { kind: "audio", outcome: "missed" }, text: "📞" });
    expect(f.controller.getSnapshot().activePeer).toBe(aliceId);
    f.controller.stop();
  });
  it("keeps a call record from a live incoming message", async () => {
    const f = makeController();
    f.controller.start();
    await authenticate(f.socket);
    const call = { kind: "video" as const, outcome: "missed" as const };
    f.socket.frame({
      type: "message",
      id: "message-call-1",
      from: bobId,
      seq: "1",
      createdAt: new Date().toISOString(),
      ciphertext: encryptTextMessage({
        senderEncryptionPrivateKey: bob.encryption.privateKey,
        recipientEncryptionPublicKey: alice.encryption.publicKey,
        senderId: bobId,
        recipientId: aliceId,
        text: "📹",
        call,
      }),
    });
    await vi.waitFor(() =>
      expect(
        f.controller.getSnapshot().chats.find((chat) => chat.peerId === bobId)
          ?.messages[0]?.call,
      ).toEqual(call),
    );
    f.controller.stop();
  });
  it("refuses to edit a call record even after it is confirmed", async () => {
    const socket = new TestSocket();
    const controller = new ChatController(alice, aliceId, session, {
      login: async () => session,
      fetchPeerKeys: async (id) => {
        if (id === bobId) return userKeys(bob);
        throw new ApiError(404, "not_found");
      },
      socketFactory: () => socket,
      updateMessage: async () => {
        throw new Error("a call record must not be edited");
      },
    });
    controller.start();
    await authenticate(socket);
    expect(await controller.calls.start(bobId)).toEqual({ ok: true });
    expect(controller.calls.hangUp()).toBe(true);
    await vi.waitFor(() => {
      expect(
        controller.getSnapshot().chats.find((chat) => chat.peerId === bobId)
          ?.messages,
      ).toHaveLength(1);
    });
    const record = controller
      .getSnapshot()
      .chats.find((chat) => chat.peerId === bobId)!.messages[0]!;
    socket.frame({
      type: "sent",
      clientMsgId: record.clientMsgId!,
      id: "row-call-1",
      seq: "1",
      createdAt: new Date().toISOString(),
    });
    await vi.waitFor(() =>
      expect(
        controller.getSnapshot().chats.find((chat) => chat.peerId === bobId)
          ?.messages[0]?.status,
      ).toBe("sent"),
    );
    expect(
      await controller.sendEdit(bobId, record.replayId!, "changed"),
    ).toEqual({ ok: false, error: "not_editable" });
    controller.stop();
  });
  it("does not send a call record after stop", async () => {
    const f = makeController();
    f.controller.start();
    await authenticate(f.socket);
    expect(await f.controller.calls.start(bobId)).toEqual({ ok: true });
    expect(f.controller.calls.hangUp()).toBe(true);
    f.controller.stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      f.socket.decoded().filter((frame) => frame.type === "send"),
    ).toHaveLength(0);
    expect(
      f.controller.getSnapshot().chats.find((chat) => chat.peerId === bobId)
        ?.messages,
    ).toBeUndefined();
  });
  it("queues a call record offline and sends it once after reconnect", async () => {
    const sockets: TestSocket[] = [];
    const queued: OutgoingFrame[] = [];
    const outbox = {
      list: async () => queued.slice(),
      put: async (_userId: string, frame: OutgoingFrame) => {
        queued.push(frame);
      },
      remove: async (_userId: string, clientMsgId: string) => {
        const index = queued.findIndex(
          (frame) => frame.clientMsgId === clientMsgId,
        );
        if (index >= 0) queued.splice(index, 1);
      },
      clear: async () => {
        queued.length = 0;
      },
    };
    const controller = new ChatController(alice, aliceId, session, {
      login: async () => session,
      fetchPeerKeys: async (id) => {
        if (id !== bobId) throw new ApiError(404, "not_found");
        return userKeys(bob);
      },
      socketFactory: () => {
        const socket = new TestSocket();
        sockets.push(socket);
        return socket;
      },
      random: () => 0,
      outbox,
    });
    controller.start();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    await authenticate(sockets[0]!);
    expect(await controller.calls.start(bobId)).toEqual({ ok: true });
    sockets[0]!.close();
    await vi.waitFor(() =>
      expect(controller.calls.getState()).toMatchObject({
        phase: "ended",
        reason: "connection_lost",
      }),
    );
    await vi.waitFor(() => {
      expect(queued).toHaveLength(1);
      expect(
        controller.getSnapshot().chats.find((chat) => chat.peerId === bobId)
          ?.messages[0]?.call,
      ).toEqual({ kind: "audio", outcome: "missed" });
    });

    await vi.waitFor(() => expect(sockets).toHaveLength(2), { timeout: 4_000 });
    await authenticate(sockets[1]!);
    await vi.waitFor(() =>
      expect(
        sockets[1]!.decoded().filter((frame) => frame.type === "send"),
      ).toHaveLength(1),
    );
    const sent = sockets[1]!.decoded().find((frame) => frame.type === "send")!;
    expect(sent.to).toBe(bobId);
    expect(sent.clientMsgId).toBe(queued[0]!.clientMsgId);
    expect(
      decryptTextMessage({
        recipientEncryptionPrivateKey: bob.encryption.privateKey,
        senderEncryptionPublicKey: alice.encryption.publicKey,
        senderId: aliceId,
        recipientId: bobId,
        ciphertext: sent.ciphertext as string,
      }),
    ).toMatchObject({ call: { kind: "audio", outcome: "missed" } });
    expect(queued).toHaveLength(1);
    controller.stop();
  });
  it("turns an incoming call_signal invite into an incoming call", async () => {
    const f = makeController();
    f.controller.start();
    await authenticate(f.socket);
    f.socket.frame(incoming());
    await vi.waitFor(() =>
      expect(f.controller.calls.getState()).toMatchObject({
        phase: "incoming",
        peerId: bobId,
      }),
    );
    expect(f.controller.calls.getState()).toMatchObject({
      phase: "incoming",
      peerId: bobId,
    });
    expect(f.keyCalls).toContain(bobId);
    f.controller.stop();
  });
  it("passes an incoming offer to CallMedia for acceptance", async () => {
    const remote: RTCSessionDescriptionInit[] = [];
    const track = {
      enabled: true,
      stops: 0,
      stop() {
        this.stops++;
      },
    };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    let closes = 0;
    let localDescription: RTCSessionDescriptionInit | null = null;
    const pc = {
      onicecandidate: null,
      ontrack: null,
      onconnectionstatechange: null,
      connectionState: "new",
      get localDescription() {
        return localDescription;
      },
      addTrack() {},
      async setRemoteDescription(d: RTCSessionDescriptionInit) {
        remote.push(d);
      },
      async createAnswer() {
        return {
          type: "answer" as const,
          sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
        };
      },
      async setLocalDescription(d: RTCSessionDescriptionInit) {
        localDescription = d;
      },
      close() {
        closes++;
      },
    } as unknown as RTCPeerConnection;
    const f = makeController({
      getUserMedia: async () => stream,
      createPeerConnection: () => pc,
    });
    f.controller.start();
    await authenticate(f.socket);
    f.socket.frame(offerFrame("0123456789abcdef0123456789abcdef"));
    await vi.waitFor(() =>
      expect(f.controller.calls.getState().phase).toBe("incoming"),
    );
    expect(f.controller.calls.getState().phase).toBe("incoming");
    expect(await f.controller.callMedia.acceptCall()).toEqual({ ok: true });
    expect(remote[0]).toEqual({
      type: "offer",
      sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
    });
    f.controller.stop();
    expect(closes).toBe(1);
    expect(track.stops).toBe(1);
  });
  it("aborts a pending microphone request when the controller stops", async () => {
    let resolve!: (stream: MediaStream) => void;
    let stops = 0;
    const stream = {
      getTracks: () => [
        {
          stop() {
            stops++;
          },
        },
      ],
    } as unknown as MediaStream;
    const f = makeController({
      getUserMedia: () =>
        new Promise((r) => {
          resolve = r;
        }),
    });
    const pending = f.controller.callMedia.startCall(bobId);
    f.controller.stop();
    resolve(stream);
    expect(await pending).toEqual({ ok: false, error: "aborted" });
    expect(stops).toBe(1);
    expect(f.controller.calls.getState().phase).toBe("idle");
  });
  it("routes call_failed, call_taken and call_ended frames to the call machine", async () => {
    const f = makeController();
    f.controller.start();
    await authenticate(f.socket);
    await f.controller.calls.start(bobId);
    const outgoing = f.controller.calls.getState();
    const id = outgoing.phase === "outgoing" ? outgoing.callId : "";
    f.socket.frame({ type: "call_failed", callId: id, code: "busy" });
    await vi.waitFor(() =>
      expect(f.controller.calls.getState()).toMatchObject({
        phase: "ended",
        reason: "busy",
      }),
    );
    expect(f.controller.calls.getState()).toMatchObject({
      phase: "ended",
      reason: "busy",
    });
    f.controller.calls.dismiss();
    f.socket.frame(incoming());
    await vi.waitFor(() =>
      expect(f.controller.calls.getState().phase).toBe("incoming"),
    );
    const incomingState = f.controller.calls.getState();
    const incomingId =
      incomingState.phase === "incoming" ? incomingState.callId : "";
    f.socket.frame({ type: "call_taken", callId: incomingId });
    await vi.waitFor(() =>
      expect(f.controller.calls.getState()).toMatchObject({
        phase: "ended",
        reason: "taken_elsewhere",
      }),
    );
    expect(f.controller.calls.getState()).toMatchObject({
      phase: "ended",
      reason: "taken_elsewhere",
    });
    f.controller.calls.dismiss();
    f.socket.frame(incoming("22222222222222222222222222222222"));
    await vi.waitFor(() =>
      expect(f.controller.calls.getState().phase).toBe("incoming"),
    );
    f.socket.frame({
      type: "call_ended",
      callId: "22222222222222222222222222222222",
      reason: "peer_offline",
    });
    await vi.waitFor(() =>
      expect(f.controller.calls.getState()).toMatchObject({
        phase: "ended",
        reason: "peer_offline",
      }),
    );
    expect(f.controller.calls.getState()).toMatchObject({
      phase: "ended",
      reason: "peer_offline",
    });
    f.controller.stop();
  });
  it("ends the running call when the connection drops", async () => {
    const f = makeController();
    f.controller.start();
    await authenticate(f.socket);
    await f.controller.calls.start(bobId);
    f.socket.close();
    await vi.waitFor(() =>
      expect(f.controller.calls.getState()).toMatchObject({
        phase: "ended",
        reason: "connection_lost",
      }),
    );
    expect(f.controller.calls.getState()).toMatchObject({
      phase: "ended",
      reason: "connection_lost",
    });
    f.controller.stop();
  });
  it("sends call_leave on pagehide and stop, but not without a running call", async () => {
    const pageWindow = new EventTarget();
    const f = makeController(
      undefined,
      pageWindow as unknown as Pick<
        Window,
        "addEventListener" | "removeEventListener"
      >,
    );
    f.controller.start();
    await authenticate(f.socket);
    await f.controller.calls.start(bobId);
    pageWindow.dispatchEvent(new Event("pagehide"));
    expect(
      f.socket.decoded().some((frame) => frame.type === "call_leave"),
    ).toBe(true);
    expect(f.controller.calls.getState()).toMatchObject({
      phase: "ended",
      reason: "connection_lost",
    });
    f.controller.stop();

    const noCallWindow = new EventTarget();
    const noCall = makeController(
      undefined,
      noCallWindow as unknown as Pick<
        Window,
        "addEventListener" | "removeEventListener"
      >,
    );
    noCall.controller.start();
    await authenticate(noCall.socket);
    noCall.controller.stop();
    expect(
      noCall.socket.decoded().some((frame) => frame.type === "call_leave"),
    ).toBe(false);

    const duringCall = makeController();
    duringCall.controller.start();
    await authenticate(duringCall.socket);
    await duringCall.controller.calls.start(bobId);
    duringCall.controller.stop();
    expect(
      duringCall.socket.decoded().some((frame) => frame.type === "call_leave"),
    ).toBe(true);
  });
  it("does not send a call frame while the socket is not authenticated", async () => {
    const f = makeController();
    f.controller.start();
    expect(await f.controller.calls.start(bobId)).toEqual({
      ok: false,
      error: "not_connected",
    });
    expect(f.socket.decoded().some((x) => x.type === "call_signal")).toBe(
      false,
    );
    f.controller.stop();
  });
  it("disposes the call machine on stop and allows a new call after start", async () => {
    const f = makeController();
    f.controller.start();
    await authenticate(f.socket);
    expect(await f.controller.calls.start(bobId)).toEqual({ ok: true });
    f.controller.stop();
    expect(f.controller.calls.getState().phase).toBe("idle");
    f.controller.start();
    await authenticate(f.socket);
    expect(await f.controller.calls.start(bobId)).toEqual({ ok: true });
    f.controller.stop();
  }, 15_000);
});
