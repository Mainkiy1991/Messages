import { describe, expect, it } from "vitest";
import { computeStickScrollTop } from "./stick-to-bottom.js";

describe("computeStickScrollTop", () => {
  it("returns the bottom for zero distance", () => {
    expect(
      computeStickScrollTop({
        distanceFromBottom: 0,
        scrollHeight: 800,
        clientHeight: 300,
      }),
    ).toBe(500);
  });

  it("preserves a 40px distance from the bottom", () => {
    expect(
      computeStickScrollTop({
        distanceFromBottom: 40,
        scrollHeight: 800,
        clientHeight: 300,
      }),
    ).toBe(460);
  });

  it("never returns a negative scroll position", () => {
    expect(
      computeStickScrollTop({
        distanceFromBottom: 100,
        scrollHeight: 200,
        clientHeight: 300,
      }),
    ).toBe(0);
  });
});
