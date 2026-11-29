import type { Strings } from "../i18n.js";
import type { ProfileError } from "./chat-controller.js";

export function profileErrorText(
  error: ProfileError,
  strings: Strings,
): string {
  switch (error) {
    case "name_required":
      return strings.profileErrorNameRequired;
    case "name_too_long":
      return strings.profileErrorNameTooLong;
    case "about_too_long":
      return strings.profileErrorAboutTooLong;
    case "invalid_chars":
      return strings.profileErrorInvalidChars;
    case "profile_not_loaded":
      return strings.profileNotLoaded;
    case "server_unavailable":
      return strings.serverUnavailable;
    case "save_failed":
      return strings.profileErrorSaveFailed;
  }
}
