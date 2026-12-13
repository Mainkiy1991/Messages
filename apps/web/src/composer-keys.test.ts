import { describe, expect, it } from "vitest";
import { shouldSubmitOnEnter } from "./composer-keys.js";

describe("shouldSubmitOnEnter", () => {
  it("submits Enter on desktop", () => {
    expect(
      shouldSubmitOnEnter({
        key: "Enter",
        shiftKey: false,
        isComposing: false,
        touchPrimary: false,
      }),
    ).toBe(true);
  });

  it("does not submit Shift+Enter on desktop", () => {
    expect(
      shouldSubmitOnEnter({
        key: "Enter",
        shiftKey: true,
        isComposing: false,
        touchPrimary: false,
      }),
    ).toBe(false);
  });

  it("does not submit while composing", () => {
    expect(
      shouldSubmitOnEnter({
        key: "Enter",
        shiftKey: false,
        isComposing: true,
        touchPrimary: false,
      }),
    ).toBe(false);
  });

  it("never submits Enter on touch-primary devices", () => {
    expect(
      shouldSubmitOnEnter({
        key: "Enter",
        shiftKey: false,
        isComposing: false,
        touchPrimary: true,
      }),
    ).toBe(false);
    expect(
      shouldSubmitOnEnter({
        key: "Enter",
        shiftKey: true,
        isComposing: false,
        touchPrimary: true,
      }),
    ).toBe(false);
  });
});
