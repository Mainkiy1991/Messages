import { describe, expect, it } from "vitest";
import {
  enableResultMessage,
  notificationsKind,
} from "./notifications-view.js";
import type { PushStatus } from "./push.js";

const status = (overrides: Partial<PushStatus> = {}): PushStatus => ({
  support: "supported",
  permission: "granted",
  serverEnabled: true,
  subscribed: false,
  ...overrides,
});
describe("notifications view model", () => {
  it("shows loading until the status is known", () =>
    expect(notificationsKind(null)).toBe("loading"));
  it("asks iPhone users to use the home screen", () =>
    expect(notificationsKind(status({ support: "needs_home_screen" }))).toBe(
      "needs_home_screen",
    ));
  it("reports unsupported browsers", () =>
    expect(notificationsKind(status({ support: "unsupported" }))).toBe(
      "unsupported",
    ));
  it("reports denied permission when not subscribed", () =>
    expect(notificationsKind(status({ permission: "denied" }))).toBe("denied"));
  it("reports a server without push", () =>
    expect(notificationsKind(status({ serverEnabled: false }))).toBe(
      "server_off",
    ));
  it("reports an enabled subscription", () =>
    expect(notificationsKind(status({ subscribed: true }))).toBe("on"));
  it("offers to enable when supported and not subscribed", () => {
    expect(notificationsKind(status())).toBe("off");
    expect(notificationsKind(status({ serverEnabled: null }))).toBe("off");
  });
  it("lets a subscribed device turn off even when permission was revoked", () =>
    expect(
      notificationsKind(
        status({
          subscribed: true,
          permission: "denied",
          serverEnabled: false,
        }),
      ),
    ).toBe("on"));
  it("maps enable results to messages", () => {
    expect(enableResultMessage("enabled")).toBeNull();
    for (const result of [
      "denied",
      "dismissed",
      "failed",
      "unavailable",
    ] as const)
      expect(enableResultMessage(result)).toBe(result);
  });
});
