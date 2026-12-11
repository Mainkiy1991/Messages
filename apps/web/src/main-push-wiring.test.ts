import { describe, expect, it } from "vitest";
import mainSource from "./main.tsx?raw";

function before(source: string, start: string, end: string) {
  const from = source.indexOf(start);
  if (from < 0) throw new Error("Missing source marker: " + start);
  const to = source.indexOf(end, from + start.length);
  return source.slice(from, to < 0 ? source.length : to);
}
describe("main push wiring", () => {
  it("keeps wake indicators and busy controls without wake-up text", () => {
    expect(mainSource).not.toContain("t.registrationWaking");
    expect(mainSource).not.toContain("t.serverWaking");
    expect(mainSource).toContain('data-testid="connection-status"');
    expect(mainSource).toContain("registrationBusy &&");
    expect(mainSource).toMatch(
      /<button className="primary" disabled=\{registrationBusy\}>/,
    );
  });
  it("keeps the profile ID out of the menu and copies the account ID", () => {
    expect(mainSource).not.toContain('data-testid="profile-id"');
    expect(mainSource).toContain("if (await copyText(userId))");
  });
  it("renders logout as a focused dialog window", () => {
    expect(mainSource).toContain('className="contacts-overlay logout-window"');
    expect(mainSource).toContain('role="dialog"');
    expect(mainSource).toContain('data-testid="logout-window"');
  });
  it("clears the local push subscription on logout", () => {
    const body = before(
      mainSource,
      "async function confirmLogout()",
      "\n  function ",
    );
    expect(body.indexOf("clearPushSubscriptionLocal()")).toBeGreaterThanOrEqual(
      0,
    );
    expect(body.indexOf("clearPushSubscriptionLocal()")).toBeLessThan(
      body.indexOf("controllerRef.current?.logout()"),
    );
  });
  it("clears the local push subscription when the device is revoked", () => {
    const body = before(
      mainSource,
      "onDeviceRevoked: async (reason) => {",
      "\n        },",
    );
    expect(body).toContain("localStorage.setItem(lastLogoutReasonKey, reason)");
    expect(body.indexOf("controllerRef.current = null")).toBeGreaterThanOrEqual(
      0,
    );
    expect(body.indexOf("clearPushSubscriptionLocal()")).toBeGreaterThan(
      body.indexOf("controllerRef.current = null"),
    );
    expect(body.indexOf("clearPushSubscriptionLocal()")).toBeLessThan(
      body.indexOf("clearSession()"),
    );
  });
  it("clears the local push subscription when entering with a seed phrase", () => {
    const body = before(
      mainSource,
      "async function enter(mnemonic: string)",
      "\n  function ",
    );
    expect(body.indexOf("clearPushSubscriptionLocal()")).toBeGreaterThan(
      body.indexOf("registrationBusyRef.current) return"),
    );
    expect(body.indexOf("clearPushSubscriptionLocal()")).toBeLessThan(
      body.indexOf("registerDeviceWithRetry"),
    );
  });
  it("clears the previous logout reason after a successful seed phrase entry", () => {
    const body = before(
      mainSource,
      "async function enter(mnemonic: string)",
      "\n  function ",
    );
    expect(
      body.indexOf("localStorage.removeItem(lastLogoutReasonKey)"),
    ).toBeGreaterThan(body.indexOf("registerDeviceWithRetry"));
  });
  it("uses the login-not-confirmed notice for login and legacy-key reasons", () => {
    const body = before(
      mainSource,
      'data-testid="device-revoked-notice"',
      "\n              </p>",
    );
    expect(body).toMatch(
      /deviceRevokedReason === "revoked_403"\s+\? t\.deviceRevokedNotice\s+: t\.loginNotConfirmedNotice/,
    );
  });
  it("refreshes the push language on language change and on startup", () => {
    const change = before(
      mainSource,
      "function changeLanguage(next: Language)",
      "\n  function ",
    );
    expect(change).toContain("refreshPushLanguage");
    const start = before(
      mainSource,
      "controller.start();",
      "const historyPeer",
    );
    expect(start).toContain("refreshPushLanguage");
  });
});
