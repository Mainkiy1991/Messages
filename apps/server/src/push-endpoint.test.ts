import { describe, expect, it } from "vitest";
import { isAllowedPushEndpoint } from "./push-endpoint.js";

describe("isAllowedPushEndpoint", () => {
  it("accepts endpoints of known push services", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com/send/abc",
      "https://web.push.apple.com/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://sub.push.services.mozilla.com/wpush/v2/abc",
      "https://sub.notify.windows.com/w/?token=abc",
    ])
      expect(isAllowedPushEndpoint(endpoint)).toBe(true);
  });
  it("rejects non-https endpoints", () => {
    for (const endpoint of [
      "http://fcm.googleapis.com/send/abc",
      "ftp://fcm.googleapis.com/a",
    ])
      expect(isAllowedPushEndpoint(endpoint)).toBe(false);
  });
  it("rejects credentials and ports", () => {
    for (const endpoint of [
      "https://user@fcm.googleapis.com/a",
      "https://user:pass@fcm.googleapis.com/a",
      "https://fcm.googleapis.com:8443/a",
    ])
      expect(isAllowedPushEndpoint(endpoint)).toBe(false);
  });
  it("rejects look-alike and foreign hosts", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com.evil.example/a",
      "https://evil-fcm.googleapis.com/a",
      "https://notify.windows.com/a",
      "https://push.services.mozilla.com/a",
      "https://127.0.0.1/a",
      "https://localhost/a",
      "https://[::1]/a",
      "https://169.254.169.254/a",
      "https://fcm.googleapis.com./a",
    ])
      expect(isAllowedPushEndpoint(endpoint)).toBe(false);
  });
  it("rejects non-URLs and overlong endpoints", () => {
    expect(isAllowedPushEndpoint("not a URL")).toBe(false);
    expect(
      isAllowedPushEndpoint("https://fcm.googleapis.com/" + "a".repeat(2048)),
    ).toBe(false);
  });
});
