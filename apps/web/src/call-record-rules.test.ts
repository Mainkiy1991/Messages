import { describe, expect, it } from "vitest";
import type { CallRecord } from "@messages/crypto";
import { isCallRecord } from "./lib/call-view.js";
import { canDeleteMessage } from "./lib/message-delete.js";
import { canEditMessage } from "./lib/message-edit.js";
import {
  isSelectable,
  joinSelectedTexts,
  selectionActions,
  type SelectionActionMessage,
} from "./lib/message-selection.js";
import { canForward, canReplyTo } from "./lib/reply.js";
import { getMessageMenuItems } from "./message-menu.js";

const call: CallRecord = { kind: "audio", outcome: "done", durationSec: 42 };

function recordMessage(
  id: string,
  direction: "in" | "out",
  extra: Partial<SelectionActionMessage> = {},
): SelectionActionMessage {
  return {
    id,
    clientMsgId: `client-${id}`,
    text: "📞",
    direction,
    status: "sent",
    seq: "1",
    replayId: `replay-${id}`,
    replayAuthor: direction === "out" ? "me" : "peer",
    call,
    ...extra,
  };
}

function textMessage(
  id: string,
  direction: "in" | "out",
  extra: Partial<SelectionActionMessage> = {},
): SelectionActionMessage {
  return {
    id,
    clientMsgId: `client-${id}`,
    text: `text ${id}`,
    direction,
    status: "sent",
    seq: "1",
    replayId: `replay-${id}`,
    replayAuthor: direction === "out" ? "me" : "peer",
    ...extra,
  };
}

function menuFor(message: SelectionActionMessage) {
  return getMessageMenuItems({
    direction: message.direction,
    deleted: Boolean(message.deleted),
    hasText: Boolean(message.text.trim()),
    decryptFailed: Boolean(message.decryptFailed),
    canReply: canReplyTo(message),
    canForward: canForward(message),
    canEdit: canEditMessage(message, "me"),
    canDelete: canDeleteMessage(message),
    canSelect: isSelectable(message),
    cleared: false,
    isCall: isCallRecord(message),
  });
}

function actionsFor(messages: SelectionActionMessage[], ids: string[]) {
  return selectionActions(messages, ids, {
    userId: "me",
    peerId: "peer",
    editState: false,
  });
}

describe("call record message menu", () => {
  it("offers only delete and select for an own record", () => {
    expect(menuFor(recordMessage("r1", "out"))).toEqual(["delete", "select"]);
  });

  it("offers only select for a foreign record", () => {
    expect(menuFor(recordMessage("r1", "in"))).toEqual(["select"]);
    expect(menuFor(recordMessage("r1", "out", { seq: undefined }))).toEqual([
      "select",
    ]);
  });

  it("never offers reply, forward, copy or edit for a record", () => {
    for (const direction of ["in", "out"] as const) {
      const items = menuFor(recordMessage("r1", direction));
      expect(items).not.toContain("reply");
      expect(items).not.toContain("forward");
      expect(items).not.toContain("copy");
      expect(items).not.toContain("edit");
    }
  });

  it("keeps the usual text menu for an ordinary message", () => {
    expect(menuFor(textMessage("m1", "out"))).toEqual([
      "reply",
      "forward",
      "copy",
      "edit",
      "delete",
      "select",
    ]);
  });
});

describe("call record selection rules", () => {
  it("forbids reply, forward, copy and edit for a record on its own", () => {
    const own = recordMessage("r1", "out");
    const ownActions = actionsFor([own], ["r1"]);
    expect(ownActions.reply).toBe(false);
    expect(ownActions.edit).toBe(false);
    expect(ownActions.copy).toBe(false);
    expect(ownActions.forward).toBe(false);
    expect(ownActions.delete).toBe(true);

    const foreign = recordMessage("r2", "in");
    const foreignActions = actionsFor([foreign], ["r2"]);
    expect(foreignActions.reply).toBe(false);
    expect(foreignActions.edit).toBe(false);
    expect(foreignActions.copy).toBe(false);
    expect(foreignActions.forward).toBe(false);
    expect(foreignActions.delete).toBe(false);
    expect(foreignActions.hide).toBe(true);
  });

  it("hides copy and forward when only records are selected", () => {
    const two = [recordMessage("r1", "out"), recordMessage("r2", "in")];
    const actions = actionsFor(two, ["r1", "r2"]);
    expect(actions.copy).toBe(false);
    expect(actions.forward).toBe(false);
  });

  it("copies and forwards only the text part of a mixed selection", () => {
    const messages = [
      recordMessage("r1", "out"),
      textMessage("m1", "out"),
      recordMessage("r2", "in"),
      textMessage("m2", "in"),
    ];
    const ids = messages.map((message) => message.id);
    const actions = actionsFor(messages, ids);
    expect(actions.copy).toBe(true);
    expect(actions.forward).toBe(true);
    expect(joinSelectedTexts(messages, ids)).toBe("text m1\ntext m2");
  });

  it("does not count records towards the forward limit", () => {
    const thirty = Array.from({ length: 30 }, (_, index) =>
      textMessage(`m${index}`, "out"),
    );
    const withRecord = [...thirty, recordMessage("r1", "out")];
    expect(
      actionsFor(
        withRecord,
        withRecord.map((message) => message.id),
      ).forward,
    ).toBe(true);
    const thirtyOne = [...thirty, textMessage("m30", "out")];
    const withRecordAndExtra = [...thirtyOne, recordMessage("r1", "out")];
    expect(
      actionsFor(
        withRecordAndExtra,
        withRecordAndExtra.map((message) => message.id),
      ).forward,
    ).toBe(false);
  });

  it("keeps records selectable even without text", () => {
    expect(isSelectable(recordMessage("r1", "out"))).toBe(true);
    expect(isSelectable(recordMessage("r1", "in", { text: "" }))).toBe(true);
    expect(isSelectable(textMessage("m1", "in", { text: "   " }))).toBe(false);
    expect(isSelectable(recordMessage("r1", "out", { deleted: true }))).toBe(
      false,
    );
    expect(
      isSelectable(recordMessage("r1", "out", { decryptFailed: true })),
    ).toBe(false);
    expect(isCallRecord(recordMessage("r1", "out", { deleted: true }))).toBe(
      false,
    );
  });

  it("rejects reply, forward and edit helpers for a record", () => {
    for (const direction of ["in", "out"] as const) {
      const record = recordMessage("r1", direction);
      expect(canReplyTo(record)).toBe(false);
      expect(canForward(record)).toBe(false);
      expect(canEditMessage(record, "me")).toBe(false);
    }
    const text = textMessage("m1", "out");
    expect(canReplyTo(text)).toBe(true);
    expect(canForward(text)).toBe(true);
    expect(canEditMessage(text, "me")).toBe(true);
  });
});
