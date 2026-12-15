import { describe, expect, it } from "vitest";
import { forwardMessage, type ForwardController } from "./forward.js";

const aliceId = "a".repeat(64);
const bobId = "b".repeat(64);

type SentCall = {
  text: string;
  replyTo: undefined;
  forwarded: boolean | undefined;
};

function makeController(activePeer: string) {
  let currentPeer = activePeer;
  const events: string[] = [];
  const sent: SentCall[] = [];
  const controller: ForwardController = {
    getSnapshot: () => ({ activePeer: currentPeer }),
    openChat: async (peerId) => {
      events.push(`open:${peerId}`);
      currentPeer = peerId;
    },
    sendText: async (text, replyTo, forwarded) => {
      events.push("send");
      sent.push({ text, replyTo, forwarded });
    },
  };
  return { controller, events, sent };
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
