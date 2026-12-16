import { describe, expect, it } from "vitest";
import {
  SELECTION_TEXT_READY_FALLBACK_MS,
  selectionTextLocked,
  selectionTextReadyOnEnter,
} from "./selection-text.js";

describe("selectionTextReadyOnEnter", () => {
  it("waits for the finger to lift after a long press", () => {
    expect(selectionTextReadyOnEnter("long-press")).toBe(false);
  });

  it("marks text ready immediately when selection comes from the menu", () => {
    expect(selectionTextReadyOnEnter("menu")).toBe(true);
  });
});

describe("selectionTextLocked", () => {
  it("locks text only while selection mode is on and text is not ready", () => {
    expect(selectionTextLocked(true, false)).toBe(true);
    expect(selectionTextLocked(true, true)).toBe(false);
    expect(selectionTextLocked(false, false)).toBe(false);
    expect(selectionTextLocked(false, true)).toBe(false);
  });

  it("keeps the fallback delay at 1500 ms", () => {
    expect(SELECTION_TEXT_READY_FALLBACK_MS).toBe(1500);
  });
});
