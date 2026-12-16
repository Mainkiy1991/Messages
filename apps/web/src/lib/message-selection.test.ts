import { describe, expect, it } from "vitest";
import {
  isSelectable,
  joinSelectedTexts,
  pruneSelection,
  toggleSelected,
  type SelectionMessage,
} from "./message-selection.js";

function message(
  id: string,
  text: string,
  extra: Partial<SelectionMessage> = {},
): SelectionMessage {
  return { id, text, ...extra };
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
