import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { strings, type Language, type Strings } from "../i18n.js";
import {
  NotificationsScreen,
  type NotificationsScreenProps,
} from "./notifications-screen.js";

function render(overrides: Partial<NotificationsScreenProps> = {}) {
  const props: NotificationsScreenProps = {
    kind: "loading",
    message: null,
    busy: false,
    strings: strings.ru,
    onEnable: () => {},
    onDisable: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(<NotificationsScreen {...props} />);
}
describe("notifications screen", () => {
  it("renders a loading state", () =>
    expect(render()).toContain(strings.ru.notificationsLoading));
  it("renders the enable button when notifications are off", () =>
    expect(render({ kind: "off" })).toContain(
      'data-testid="notifications-enable"',
    ));
  it("renders the disable button when notifications are on", () =>
    expect(render({ kind: "on" })).toContain(
      'data-testid="notifications-disable"',
    ));
  it("renders instructions without a button when permission is denied", () => {
    const html = render({ kind: "denied" });
    expect(html).toContain(strings.ru.notificationsDenied);
    expect(html).not.toContain('data-testid="notifications-enable"');
  });
  it("renders the home screen steps for iOS", () =>
    expect(render({ kind: "needs_home_screen" })).toContain(
      strings.ru.notificationsHomeScreen,
    ));
  it("renders an unsupported browser message without a button", () => {
    const html = render({ kind: "unsupported" });
    expect(html).toContain(strings.ru.notificationsUnsupported);
    expect(html).not.toContain('data-testid="notifications-enable"');
  });
  it("renders a server-off message without a button", () => {
    const html = render({ kind: "server_off" });
    expect(html).toContain(strings.ru.notificationsServerOff);
    expect(html).not.toContain('data-testid="notifications-enable"');
  });
  it("renders a visible alert for a failed enable result", () => {
    const html = render({ message: "failed" });
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-testid="notifications-message"');
    expect(html).toContain(strings.ru.notificationsFailed);
  });
  it("has notification texts in all languages", () => {
    const keys = Object.keys(strings.ru).filter((key) =>
      key.startsWith("notifications"),
    ) as (keyof Strings)[];
    for (const lang of ["ru", "en", "uk"] as Language[])
      for (const key of keys)
        expect(String(strings[lang][key]).trim()).not.toBe("");
    for (const key of [
      "notificationsEnable",
      "notificationsDisable",
      "notificationsIntro",
    ] as const) {
      expect(strings.en[key]).not.toBe(strings.ru[key]);
      expect(strings.uk[key]).not.toBe(strings.ru[key]);
    }
  });
  it("disables the buttons while busy", () => {
    const buttonTag = (html: string, testId: string) =>
      html.match(
        new RegExp('<button\\b[^>]*data-testid="' + testId + '"[^>]*>'),
      )?.[0] ?? "";
    const off = buttonTag(
      render({ kind: "off", busy: true }),
      "notifications-enable",
    );
    const on = buttonTag(
      render({ kind: "on", busy: true }),
      "notifications-disable",
    );
    expect(off).toContain("disabled");
    expect(on).toContain("disabled");
    expect(
      buttonTag(render({ kind: "off", busy: false }), "notifications-enable"),
    ).not.toContain("disabled");
    expect(
      buttonTag(render({ kind: "on", busy: false }), "notifications-disable"),
    ).not.toContain("disabled");
  });
});
