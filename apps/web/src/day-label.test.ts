import { describe, expect, it } from "vitest";
import { formatDayLabel, needsDaySeparator } from "./day-label.js";

describe("formatDayLabel", () => {
  const now = new Date(2026, 0, 15, 12);

  it.each([
    ["ru", "18 ноября"],
    ["en", "November 18"],
    ["uk", "18 листопада"],
  ] as const)("formats the current year in %s", (language, expected) => {
    expect(formatDayLabel(new Date(2026, 10, 18, 9, 30), language, now)).toBe(
      expected,
    );
  });

  it("includes the year for a past year", () => {
    expect(formatDayLabel(new Date(2025, 10, 18, 9, 30), "en", now)).toBe(
      "November 18, 2025",
    );
  });

  it("uses the local calendar day across midnight", () => {
    const beforeMidnight = new Date(2026, 0, 15, 23, 59);
    const afterMidnight = new Date(2026, 0, 16, 0, 0);

    expect(needsDaySeparator(afterMidnight, beforeMidnight)).toBe(true);
  });

  it("uses the local date near midnight", () => {
    expect(formatDayLabel(new Date(2026, 0, 1, 23, 30), "en", now)).toBe(
      "January 1",
    );
  });

  it("does not compare by a 24-hour interval", () => {
    const first = new Date(2026, 0, 15, 23, 59);
    const second = new Date(2026, 0, 16, 0, 0);

    expect(second.getTime() - first.getTime()).toBeLessThan(
      24 * 60 * 60 * 1000,
    );
    expect(needsDaySeparator(second, first)).toBe(true);
  });

  it("uses one separator for messages on the same calendar day", () => {
    const first = new Date(2026, 0, 15, 0, 1);
    const second = new Date(2026, 0, 15, 23, 59);

    expect(needsDaySeparator(first, undefined)).toBe(true);
    expect(needsDaySeparator(second, first)).toBe(false);
  });
});
