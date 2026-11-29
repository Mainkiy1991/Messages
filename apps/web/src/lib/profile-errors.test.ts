import { describe, expect, it } from "vitest";
import { strings } from "../i18n.js";
import { profileErrorText } from "./profile-errors.js";
import type { ProfileError } from "./chat-controller.js";

const errors: ProfileError[] = [
  "name_required",
  "name_too_long",
  "about_too_long",
  "invalid_chars",
  "profile_not_loaded",
  "server_unavailable",
  "save_failed",
];

describe("profileErrorText", () => {
  it("returns translated text for every profile error", () => {
    for (const language of ["ru", "en", "uk"] as const) {
      const results = errors.map((error) =>
        profileErrorText(error, strings[language]),
      );
      expect(results.every((text) => text.length > 0)).toBe(true);
      expect(results[5]).toBe(strings[language].serverUnavailable);
      const uniqueNonServerErrors = new Set(
        results.filter((_, index) => index !== 5),
      );
      expect(uniqueNonServerErrors.size).toBe(6);
    }
  });

  it("uses distinct Russian and Ukrainian text from English", () => {
    for (const error of errors) {
      expect(profileErrorText(error, strings.ru)).not.toBe(
        profileErrorText(error, strings.en),
      );
      expect(profileErrorText(error, strings.uk)).not.toBe(
        profileErrorText(error, strings.en),
      );
    }
  });
});
