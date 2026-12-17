import { describe, expect, it } from "vitest";
import {
  FORWARD_MAX_MESSAGES,
  forwardMessage,
  forwardMessages,
  type ForwardController,
} from "./forward.js";

const aliceId = "a".repeat(64);
const bobId = "b".repeat(64);
const carolId = "c".repeat(64);

type SentCall = {
  text: string;
  replyTo: undefined;
  forwarded: boolean | undefined;
};

function makeController(
  activePeer: string,
  openChat?: (
    peerId: string,
    setActivePeer: (peerId: string) => void,
  ) => Promise<void>,
  sendText?: (text: string, setError: (error: string) => void) => Promise<void>,
) {
  let currentPeer = activePeer;
  let currentError: string | undefined;
  const events: string[] = [];
  const sent: SentCall[] = [];
  const controller: ForwardController = {
    getSnapshot: () => ({ activePeer: currentPeer, error: currentError }),
    openChat: async (peerId) => {
      events.push(`open:${peerId}`);
      if (openChat) await openChat(peerId, (next) => (currentPeer = next));
      else currentPeer = peerId;
    },
    sendText: async (text, replyTo, forwarded) => {
      events.push("send");
      sent.push({ text, replyTo, forwarded });
      if (sendText) await sendText(text, (error) => (currentError = error));
      else currentError = "";
    },
  };
  return { controller, events, sent };
}

function messages(texts: readonly string[]) {
  return texts.map((text) => ({ ...baseMessage, text }));
}

const baseMessage = {
  text: "source text",
  deleted: false,
  decryptFailed: false,
};

describe("forwardMessage", () => {
  it("opens the target chat and only then sends the message as forwarded", async () => {
    const { controller, events, sent } = makeController(aliceId);
    await forwardMessage(controller, bobId, baseMessage);
    expect(events).toEqual([`open:${bobId}`, "send"]);
    expect(sent).toEqual([
      { text: "source text", replyTo: undefined, forwarded: true },
    ]);
  });

  it("does not reopen the chat when the target is already active", async () => {
    const { controller, events, sent } = makeController(bobId);
    await forwardMessage(controller, bobId, baseMessage);
    expect(events).toEqual(["send"]);
    expect(sent).toHaveLength(1);
  });

  it("uses the original message text and never passes its reply reference", async () => {
    const { controller, events, sent } = makeController(bobId);
    await forwardMessage(controller, bobId, {
      ...baseMessage,
      text: "original message text",
      replyTo: { id: "original-replay-id", author: "self", preview: "old" },
    });
    expect(events).toEqual(["send"]);
    expect(sent).toEqual([
      {
        text: "original message text",
        replyTo: undefined,
        forwarded: true,
      },
    ]);
  });

  it("does not send when openChat leaves the previous chat active", async () => {
    const { controller, events, sent } = makeController(
      aliceId,
      async () => {},
    );
    await forwardMessage(controller, bobId, baseMessage);
    expect(events).toEqual([`open:${bobId}`]);
    expect(sent).toEqual([]);
  });

  it("does not send or throw when openChat rejects", async () => {
    const { controller, events, sent } = makeController(aliceId, async () => {
      throw new Error("invalid_id");
    });
    await expect(
      forwardMessage(controller, bobId, baseMessage),
    ).resolves.toBeUndefined();
    expect(events).toEqual([`open:${bobId}`]);
    expect(sent).toEqual([]);
  });

  it("does not send when another chat becomes active during openChat", async () => {
    const { controller, events, sent } = makeController(
      aliceId,
      async (_peerId, setActivePeer) => {
        setActivePeer(carolId);
      },
    );
    await forwardMessage(controller, bobId, baseMessage);
    expect(events).toEqual([`open:${bobId}`]);
    expect(sent).toEqual([]);
  });

  it("does nothing when the message cannot be forwarded", async () => {
    for (const message of [
      { ...baseMessage, deleted: true },
      { ...baseMessage, decryptFailed: true },
      { ...baseMessage, text: "   " },
    ]) {
      const { controller, events } = makeController(aliceId);
      await forwardMessage(controller, bobId, message);
      expect(events).toEqual([]);
    }
  });
});

describe("forwardMessages", () => {
  it("forwards messages one by one in feed order", async () => {
    const { controller, events, sent } = makeController(aliceId);
    const result = await forwardMessages(
      controller,
      bobId,
      messages(["first", "second", "third"]),
    );
    expect(events).toEqual([`open:${bobId}`, "send", "send", "send"]);
    expect(sent.map((call) => call.text)).toEqual(["first", "second", "third"]);
    expect(sent.every((call) => call.forwarded === true)).toBe(true);
    expect(result).toEqual({ sent: 3, total: 3 });
  });

  it("stops at the first sendText exception and reports how many were sent", async () => {
    const { controller, events, sent } = makeController(
      bobId,
      undefined,
      async (text) => {
        if (text === "second") throw new Error("offline");
      },
    );
    const result = await forwardMessages(
      controller,
      bobId,
      messages(["first", "second", "third"]),
    );
    expect(result).toEqual({ sent: 1, total: 3 });
    expect(sent.map((call) => call.text)).toEqual(["first", "second"]);
    expect(events.filter((event) => event === "send")).toHaveLength(2);
  });

  it("stops at the first sendText error set without an exception", async () => {
    const { controller, sent } = makeController(
      bobId,
      undefined,
      async (text, setError) => {
        if (text === "second") setError("server_unavailable");
        else setError("");
      },
    );
    const result = await forwardMessages(
      controller,
      bobId,
      messages(["first", "second", "third"]),
    );
    expect(result).toEqual({ sent: 1, total: 3 });
    expect(sent.map((call) => call.text)).toEqual(["first", "second"]);
  });

  it("stops when the target chat was not opened", async () => {
    const { controller, events, sent } = makeController(
      aliceId,
      async () => {},
    );
    const result = await forwardMessages(
      controller,
      bobId,
      messages(["first", "second"]),
    );
    expect(result).toEqual({ sent: 0, total: 2 });
    expect(events).toEqual([`open:${bobId}`]);
    expect(sent).toEqual([]);
  });

  it("does not open or send anything for an empty list", async () => {
    const { controller, events } = makeController(aliceId);
    const result = await forwardMessages(controller, bobId, []);
    expect(result).toEqual({ sent: 0, total: 0 });
    expect(events).toEqual([]);
  });

  it("sends no more than thirty messages", async () => {
    const { controller, sent } = makeController(bobId);
    const list = messages(
      Array.from(
        { length: FORWARD_MAX_MESSAGES + 5 },
        (_, index) => `message ${index}`,
      ),
    );
    const result = await forwardMessages(controller, bobId, list);
    expect(sent).toHaveLength(FORWARD_MAX_MESSAGES);
    expect(sent[0]?.text).toBe("message 0");
    expect(sent.at(-1)?.text).toBe(`message ${FORWARD_MAX_MESSAGES - 1}`);
    expect(result).toEqual({
      sent: FORWARD_MAX_MESSAGES,
      total: FORWARD_MAX_MESSAGES + 5,
    });
  });
});
