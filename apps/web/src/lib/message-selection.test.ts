import { describe, expect, it } from "vitest";
import {
  isSelectable,
  joinSelectedTexts,
  pruneSelection,
  selectionActions,
  toggleSelected,
  type SelectionActionMessage,
  type SelectionMessage,
} from "./message-selection.js";

function message(
  id: string,
  text: string,
  extra: Partial<SelectionMessage> = {},
): SelectionMessage {
  return { id, text, ...extra };
}

function actionMessage(
  id: string,
  direction: "in" | "out",
  extra: Partial<SelectionActionMessage> = {},
): SelectionActionMessage {
  return {
    id,
    clientMsgId: `client-${id}`,
    text: "Hello",
    direction,
    status: "sent",
    seq: "1",
    replayId: `replay-${id}`,
    ...extra,
  };
}

describe("isSelectable", () => {
  it("accepts a message with text that is neither deleted nor undecryptable", () => {
    expect(isSelectable(message("a", "Hello"))).toBe(true);
  });

  it("rejects deleted, undecryptable and empty messages", () => {
    expect(isSelectable(message("a", "Hello", { deleted: true }))).toBe(false);
    expect(isSelectable(message("a", "Hello", { decryptFailed: true }))).toBe(
      false,
    );
    expect(isSelectable(message("a", "   "))).toBe(false);
    expect(isSelectable(message("a", ""))).toBe(false);
  });
});

describe("toggleSelected", () => {
  it("adds a missing id and removes a present one without mutating the input", () => {
    const source = ["a"];
    expect(toggleSelected(source, "b")).toEqual(["a", "b"]);
    expect(toggleSelected(source, "a")).toEqual([]);
    expect(source).toEqual(["a"]);
  });
});

describe("pruneSelection", () => {
  it("drops ids that are no longer selectable and keeps the rest in order", () => {
    const messages = [
      message("a", "first"),
      message("b", "second", { deleted: true }),
      message("c", "third", { decryptFailed: true }),
      message("d", "fourth"),
    ];
    expect(pruneSelection(["d", "b", "a", "c", "x"], messages)).toEqual([
      "d",
      "a",
    ]);
  });

  it("returns an empty list when no selected message remains", () => {
    expect(
      pruneSelection(["b"], [message("b", "gone", { deleted: true })]),
    ).toEqual([]);
  });
});

describe("joinSelectedTexts", () => {
  it("joins selected texts in feed order, not in selection order", () => {
    const messages = [
      message("a", "First"),
      message("b", "Second"),
      message("c", "Third"),
    ];
    expect(joinSelectedTexts(messages, ["c", "a"])).toBe("First\nThird");
  });

  it("ignores unselected and non-selectable messages", () => {
    const messages = [
      message("a", "First"),
      message("b", "Deleted", { deleted: true }),
      message("c", "Third"),
    ];
    expect(joinSelectedTexts(messages, ["b", "c"])).toBe("Third");
    expect(joinSelectedTexts(messages, [])).toBe("");
  });
});

describe("selectionActions", () => {
  it("offers all actions for one own delivered message", () => {
    const messages = [actionMessage("a", "out")];
    expect(
      selectionActions(messages, ["a"], {
        userId: "me",
        peerId: "peer",
        editState: false,
      }),
    ).toEqual({
      reply: true,
      edit: true,
      delete: true,
      hide: false,
      copy: true,
      forward: true,
    });
  });

  it("offers reply, hide, copy and forward for one foreign message", () => {
    const messages = [actionMessage("a", "in")];
    expect(
      selectionActions(messages, ["a"], {
        userId: "me",
        peerId: "peer",
        editState: false,
      }),
    ).toEqual({
      reply: true,
      edit: false,
      delete: false,
      hide: true,
      copy: true,
      forward: true,
    });
  });

  it("offers copy and forward when several own messages are selected", () => {
    const messages = [actionMessage("a", "out"), actionMessage("b", "out")];
    expect(
      selectionActions(messages, ["a", "b"], {
        userId: "me",
        peerId: "peer",
        editState: false,
      }),
    ).toEqual({
      reply: false,
      edit: false,
      delete: false,
      hide: false,
      copy: true,
      forward: true,
    });
  });

  it("hides edit and delete while another edit is in progress", () => {
    const messages = [actionMessage("a", "out")];
    expect(
      selectionActions(messages, ["a"], {
        userId: "me",
        peerId: "peer",
        editState: true,
      }),
    ).toEqual({
      reply: true,
      edit: false,
      delete: false,
      hide: false,
      copy: true,
      forward: true,
    });
  });

  it("offers hide for incoming messages of a peer chat", () => {
    const one = [actionMessage("a", "in")];
    expect(
      selectionActions(one, ["a"], {
        userId: "me",
        peerId: "peer",
        editState: false,
      }).hide,
    ).toBe(true);
    const many = [
      actionMessage("a", "in"),
      actionMessage("b", "in"),
      actionMessage("c", "in"),
    ];
    expect(
      selectionActions(many, ["a", "b", "c"], {
        userId: "me",
        peerId: "peer",
        editState: false,
      }).hide,
    ).toBe(true);
  });

  it("offers neither delete nor hide for a mixed selection", () => {
    const messages = [actionMessage("a", "out"), actionMessage("b", "in")];
    const actions = selectionActions(messages, ["a", "b"], {
      userId: "me",
      peerId: "peer",
      editState: false,
    });
    expect(actions.delete).toBe(false);
    expect(actions.hide).toBe(false);
  });

  it("refuses hide in the saved chat and for deleted incoming rows", () => {
    const incoming = [actionMessage("a", "in")];
    expect(
      selectionActions(incoming, ["a"], {
        userId: "me",
        peerId: "me",
        editState: false,
      }).hide,
    ).toBe(false);
    const deleted = [actionMessage("a", "in", { deleted: true })];
    expect(
      selectionActions(deleted, ["a"], {
        userId: "me",
        peerId: "peer",
        editState: false,
      }).hide,
    ).toBe(false);
  });

  it("allows hide for one hundred incoming messages but not one hundred one", () => {
    const hundred = Array.from({ length: 100 }, (_, index) =>
      actionMessage(`m${index}`, "in"),
    );
    const idsHundred = hundred.map((message) => message.id);
    expect(
      selectionActions(hundred, idsHundred, {
        userId: "me",
        peerId: "peer",
        editState: false,
      }).hide,
    ).toBe(true);
    const hundredOne = [...hundred, actionMessage("m100", "in")];
    expect(
      selectionActions(hundredOne, [...idsHundred, "m100"], {
        userId: "me",
        peerId: "peer",
        editState: false,
      }).hide,
    ).toBe(false);
  });

  it("allows forward for exactly thirty selected messages but not thirty one", () => {
    const thirty = Array.from({ length: 30 }, (_, index) =>
      actionMessage(`m${index}`, "out"),
    );
    const idsThirty = thirty.map((message) => message.id);
    expect(
      selectionActions(thirty, idsThirty, {
        userId: "me",
        editState: false,
      }).forward,
    ).toBe(true);
    const thirtyOne = [...thirty, actionMessage("m30", "out")];
    expect(
      selectionActions(thirtyOne, [...idsThirty, "m30"], {
        userId: "me",
        editState: false,
      }).forward,
    ).toBe(false);
  });

  it("disables forward when at least one selected message cannot be forwarded", () => {
    for (const blocked of [
      actionMessage("b", "out", { deleted: true }),
      actionMessage("b", "in", { decryptFailed: true }),
      actionMessage("b", "out", { text: "   " }),
    ]) {
      const messages = [actionMessage("a", "out"), blocked];
      expect(
        selectionActions(messages, ["a", "b"], {
          userId: "me",
          editState: false,
        }).forward,
      ).toBe(false);
    }
  });
});
