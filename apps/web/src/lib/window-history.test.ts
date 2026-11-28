import { describe, expect, it } from "vitest";
import { popstateDecision } from "./window-history.js";

describe("popstateDecision", () => {
  it.each([
    {
      name: "ignores the matching restored window entry",
      input: { restoring: true, stateHasKey: true, closing: false },
      expected: "ignore",
    },
    {
      name: "does not ignore a restored entry without the window key",
      input: { restoring: true, stateHasKey: false, closing: false },
      expected: "try-step",
    },
    {
      name: "closes when the window is closing",
      input: { restoring: false, stateHasKey: false, closing: true },
      expected: "close",
    },
    {
      name: "tries an internal step for a regular Back event",
      input: { restoring: false, stateHasKey: false, closing: false },
      expected: "try-step",
    },
  ] as const)("$name", ({ input, expected }) => {
    expect(popstateDecision(input)).toBe(expected);
  });
});
