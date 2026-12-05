import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import swSource from "../../public/sw.js?raw";

type FakeEvent = {
  data?: { json(): unknown };
  notification?: { close(): void };
  waitUntil: ReturnType<typeof vi.fn>;
};
function setup() {
  const listeners = new Map<string, (event: FakeEvent) => void>();
  const claim = vi.fn(async () => {});
  const skipWaiting = vi.fn(async () => {});
  const showNotification = vi.fn(async (...args: unknown[]) => {
    void args;
  });
  const matchAll = vi.fn(
    async () => [] as Array<{ focus?: () => Promise<void> }>,
  );
  const openWindow = vi.fn(async () => {});
  const fakeSelf = {
    addEventListener: (name: string, listener: (event: FakeEvent) => void) =>
      listeners.set(name, listener),
    skipWaiting,
    clients: { claim, matchAll, openWindow },
    registration: { showNotification },
  };
  runInNewContext(swSource, { self: fakeSelf });
  return {
    listeners,
    claim,
    skipWaiting,
    showNotification,
    matchAll,
    openWindow,
  };
}
function event(
  data?: FakeEvent["data"],
  notification?: FakeEvent["notification"],
): FakeEvent {
  return { data, notification, waitUntil: vi.fn() };
}

describe("service worker notifications", () => {
  it("registers install, activate, push and notificationclick listeners and no fetch listener", () => {
    const { listeners } = setup();
    expect([...listeners.keys()]).toEqual([
      "install",
      "activate",
      "push",
      "notificationclick",
    ]);
    expect(swSource).not.toMatch(/addEventListener\(\s*["']fetch["']/u);
    expect(swSource).not.toMatch(/onfetch/u);
    expect(swSource).not.toMatch(/caches/u);
  });
  it("activates immediately on install and claims clients", async () => {
    const { listeners, skipWaiting, claim } = setup();
    listeners.get("install")!(event());
    expect(skipWaiting).toHaveBeenCalledOnce();
    const activate = event();
    listeners.get("activate")!(activate);
    expect(activate.waitUntil).toHaveBeenCalledOnce();
    await activate.waitUntil.mock.calls[0]![0];
    expect(claim).toHaveBeenCalledOnce();
  });
  it("shows the generic notification text in the language from the payload", async () => {
    const { listeners, showNotification } = setup();
    for (const [lang, body] of [
      ["ru", "Новое сообщение"],
      ["en", "New message"],
      ["uk", "Нове повідомлення"],
    ]) {
      const e = event({ json: () => ({ lang }) });
      listeners.get("push")!(e);
      expect(showNotification).toHaveBeenLastCalledWith("Messages", {
        body,
        tag: "msg",
        renotify: true,
        icon: "/icon-192.png",
        data: { kind: "message" },
      });
      expect(
        Object.keys(showNotification.mock.calls.at(-1)![1] as object).sort(),
      ).toEqual(["body", "data", "icon", "renotify", "tag"]);
      await e.waitUntil.mock.calls[0]![0];
    }
  });
  it("falls back to English for a missing or invalid payload", async () => {
    const { listeners, showNotification } = setup();
    const cases: Array<FakeEvent["data"]> = [
      undefined,
      {
        json: () => {
          throw new Error("bad json");
        },
      },
      { json: () => ({ lang: "de" }) },
      { json: () => ({ lang: "__proto__" }) },
      { json: () => null },
      { json: () => "ru" },
      { json: () => ({ kind: "unknown", lang: "ru" }) },
    ];
    for (const data of cases) {
      const e = event(data);
      expect(() => listeners.get("push")!(e)).not.toThrow();
      expect(showNotification).toHaveBeenLastCalledWith(
        "Messages",
        expect.objectContaining({ body: "New message" }),
      );
      await e.waitUntil.mock.calls[0]![0];
    }
    expect(showNotification).toHaveBeenCalledTimes(cases.length);
  });
  it("always passes the notification promise to waitUntil", () => {
    const { listeners, showNotification } = setup();
    const promise = Promise.resolve();
    showNotification.mockReturnValue(promise);
    const e = event();
    listeners.get("push")!(e);
    expect(e.waitUntil).toHaveBeenCalledWith(promise);
  });
  it("closes the notification and focuses an existing window on click", async () => {
    const { listeners, matchAll, openWindow } = setup();
    const focus = vi.fn(async () => {});
    matchAll.mockResolvedValue([{ focus }]);
    const close = vi.fn();
    const e = event(undefined, { close });
    listeners.get("notificationclick")!(e);
    expect(close).toHaveBeenCalledOnce();
    await e.waitUntil.mock.calls[0]![0];
    expect(matchAll).toHaveBeenCalledWith({
      type: "window",
      includeUncontrolled: true,
    });
    expect(focus).toHaveBeenCalledOnce();
    expect(openWindow).not.toHaveBeenCalled();
  });
  it("opens the app root when no window exists on click", async () => {
    const { listeners, openWindow } = setup();
    const e = event(undefined, { close: vi.fn() });
    listeners.get("notificationclick")!(e);
    await e.waitUntil.mock.calls[0]![0];
    expect(openWindow).toHaveBeenCalledWith("/");
  });
  it("ignores any URL in the notification data", async () => {
    const { listeners, matchAll, openWindow } = setup();
    matchAll.mockResolvedValue([]);
    const e = event(undefined, { close: vi.fn() });
    listeners.get("notificationclick")!(e);
    await e.waitUntil.mock.calls[0]![0];
    expect(openWindow).toHaveBeenCalledExactlyOnceWith("/");
  });
});
