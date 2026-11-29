import { describe, expect, it } from "vitest";
import { strings } from "./i18n.js";

const keys = [
  "profileMe",
  "profileNameLabel",
  "profileAboutLabel",
  "profileSaved",
  "profileHint",
  "profileNotLoaded",
  "profileLoadFailed",
  "profileErrorNameRequired",
  "profileErrorNameTooLong",
  "profileErrorAboutTooLong",
  "profileErrorInvalidChars",
  "profileErrorSaveFailed",
] as const;

describe("my profile translations", () => {
  it("keeps every profile label translated across all three languages", () => {
    for (const key of keys) {
      expect(strings.ru[key].length).toBeGreaterThan(0);
      expect(strings.en[key].length).toBeGreaterThan(0);
      expect(strings.uk[key].length).toBeGreaterThan(0);
      expect(strings.ru[key]).not.toBe(strings.en[key]);
      expect(strings.uk[key]).not.toBe(strings.en[key]);
    }
  });

  it("includes a substantial translated privacy hint in each language", () => {
    const hints = [
      strings.ru.profileHint,
      strings.en.profileHint,
      strings.uk.profileHint,
    ];
    expect(hints.every((hint) => hint.length > 100)).toBe(true);
    expect(new Set(hints).size).toBe(3);
  });
});
