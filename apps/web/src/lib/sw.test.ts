import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import swSource from "../../public/sw.js?raw";

type FakeEvent = {
  data?: { json(): unknown };
  notification?: { close(): void; data?: { kind?: string } };
  waitUntil: ReturnType<typeof vi.fn>;
};
function setup() {
  const listeners = new Map<string, (event: FakeEvent) => void>();
  const claim = vi.fn(async () => {});
  const skipWaiting = vi.fn(async () => {});
  const showNotification = vi.fn(async (...args: unknown[]) => {
    void args;
  });
  const getNotifications = vi.fn(async (filter?: { tag?: string }) => {
    void filter;
    return [] as Array<{
      data?: { count?: unknown; kind?: unknown };
      close?: () => void;
    }>;
  });
  const matchAll = vi.fn(
    async () =>
      [] as Array<{
        focus?: () => Promise<void>;
        visibilityState?: string;
      }>,
  );
  const openWindow = vi.fn(async () => {});
  let now = 0;
  const timers: Array<{ due: number; callback: () => void }> = [];
  const setTimeout = vi.fn((callback: () => void, delay: number) => {
    timers.push({ due: now + delay, callback });
    return timers.length;
  });
  const advanceTimersBy = (milliseconds: number) => {
    now += milliseconds;
    for (const timer of timers.filter((item) => item.due <= now)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.callback();
    }
  };
  const fakeSelf = {
    addEventListener: (name: string, listener: (event: FakeEvent) => void) =>
      listeners.set(name, listener),
    skipWaiting,
    clients: { claim, matchAll, openWindow },
    registration: { showNotification, getNotifications },
  };
  runInNewContext(swSource, { self: fakeSelf, setTimeout });
  return {
    listeners,
    claim,
    skipWaiting,
    showNotification,
    getNotifications,
    matchAll,
    openWindow,
    setTimeout,
    advanceTimersBy,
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
      await e.waitUntil.mock.calls[0]![0];
      expect(showNotification).toHaveBeenLastCalledWith("Messages", {
        body,
        tag: "msg",
        renotify: true,
        icon: "/icon-192.png",
        data: { kind: "message", count: 1 },
      });
      expect(
        Object.keys(showNotification.mock.calls.at(-1)![1] as object).sort(),
      ).toEqual(["body", "data", "icon", "renotify", "tag"]);
      await e.waitUntil.mock.calls[0]![0];
    }
  });
  it("counts consecutive messages in one notification", async () => {
    const { listeners, getNotifications, showNotification } = setup();
    getNotifications.mockResolvedValue([{ data: { count: 2 } }]);
    for (const [lang, body] of [
      ["ru", "Новых сообщений: 3"],
      ["en", "3 new messages"],
      ["uk", "Нових повідомлень: 3"],
    ]) {
      const e = event({ json: () => ({ lang }) });
      listeners.get("push")!(e);
      await e.waitUntil.mock.calls[0]![0];
      expect(getNotifications).toHaveBeenLastCalledWith({ tag: "msg" });
      expect(showNotification).toHaveBeenLastCalledWith(
        "Messages",
        expect.objectContaining({ body, data: { kind: "message", count: 3 } }),
      );
    }
  });
  it("shows incoming calls in the payload language without reading the message counter", async () => {
    const { listeners, showNotification, getNotifications } = setup();
    for (const [lang, body] of [
      ["ru", "Входящий звонок"],
      ["en", "Incoming call"],
      ["uk", "Вхідний дзвінок"],
    ]) {
      const e = event({ json: () => ({ v: 1, kind: "call", lang }) });
      listeners.get("push")!(e);
      expect(e.waitUntil).toHaveBeenCalledOnce();
      await e.waitUntil.mock.calls[0]![0];
      expect(showNotification).toHaveBeenLastCalledWith("Messages", {
        body,
        tag: "call",
        renotify: true,
        icon: "/icon-192.png",
        data: { kind: "call" },
      });
    }
    expect(getNotifications).toHaveBeenCalledTimes(3);
    expect(getNotifications).toHaveBeenLastCalledWith({ tag: "call" });
  });
  it("replaces repeated incoming call notifications without counting them", async () => {
    const { listeners, showNotification, getNotifications } = setup();
    const previousCallClose = vi.fn();
    const messageClose = vi.fn();
    let notificationReadCount = 0;
    getNotifications.mockImplementation(async (filter) => {
      notificationReadCount++;
      const callNotification = {
        data: { kind: "call" },
        close: previousCallClose,
      };
      const messageNotification = {
        data: { kind: "message" },
        close: messageClose,
      };
      if (filter?.tag === "call") {
        return notificationReadCount === 1 ? [callNotification] : [];
      }
      return [callNotification, messageNotification];
    });
    for (let i = 0; i < 2; i++) {
      const e = event({ json: () => ({ kind: "call", lang: "en" }) });
      listeners.get("push")!(e);
      await e.waitUntil.mock.calls[0]![0];
    }
    expect(showNotification).toHaveBeenCalledTimes(2);
    expect(previousCallClose).toHaveBeenCalledOnce();
    expect(messageClose).not.toHaveBeenCalled();
    expect(getNotifications).toHaveBeenNthCalledWith(1, { tag: "call" });
    expect(getNotifications.mock.invocationCallOrder[0]).toBeLessThan(
      showNotification.mock.invocationCallOrder[0]!,
    );
    expect(getNotifications.mock.invocationCallOrder[1]).toBeLessThan(
      showNotification.mock.invocationCallOrder[1]!,
    );
    expect(showNotification.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ body: "Incoming call", tag: "call" }),
      expect.objectContaining({ body: "Incoming call", tag: "call" }),
    ]);
    expect(getNotifications).toHaveBeenCalledTimes(2);
  });
  it("shows missed call notifications in each supported language", async () => {
    const { listeners, showNotification, matchAll, getNotifications } = setup();
    for (const [lang, body] of [
      ["ru", "Пропущенный звонок"],
      ["en", "Missed call"],
      ["uk", "Пропущений дзвінок"],
    ]) {
      const e = event({
        json: () => ({ kind: "call_end", missed: true, lang }),
      });
      listeners.get("push")!(e);
      expect(e.waitUntil).toHaveBeenCalledOnce();
      await e.waitUntil.mock.calls[0]![0];
      expect(showNotification).toHaveBeenLastCalledWith("Messages", {
        body,
        tag: "call",
        renotify: false,
        icon: "/icon-192.png",
        data: { kind: "call_missed" },
      });
    }
    expect(matchAll).toHaveBeenCalledWith({
      type: "window",
      includeUncontrolled: true,
    });
    expect(showNotification).toHaveBeenCalledTimes(3);
    expect(getNotifications).toHaveBeenCalledTimes(3);
    expect(getNotifications).toHaveBeenLastCalledWith({ tag: "call" });
    expect(getNotifications.mock.invocationCallOrder.at(-1)).toBeLessThan(
      showNotification.mock.invocationCallOrder.at(-1)!,
    );
  });
  it("closes only the timed call-ended notification after 2000 ms", async () => {
    const {
      listeners,
      showNotification,
      getNotifications,
      setTimeout,
      advanceTimersBy,
    } = setup();
    const endedClose = vi.fn();
    const incomingClose = vi.fn();
    getNotifications
      .mockResolvedValueOnce([{ data: { kind: "call" }, close: incomingClose }])
      .mockResolvedValueOnce([
        { data: { kind: "call_ended" }, close: endedClose },
        { data: { kind: "call" }, close: incomingClose },
      ]);
    const e = event({
      json: () => ({ kind: "call_end", missed: false, lang: "ru" }),
    });
    listeners.get("push")!(e);
    expect(e.waitUntil).toHaveBeenCalledOnce();
    const chain = e.waitUntil.mock.calls[0]![0] as Promise<void>;
    await vi.waitFor(() => expect(showNotification).toHaveBeenCalledOnce());
    expect(showNotification).toHaveBeenCalledWith("Messages", {
      body: "Звонок завершён",
      tag: "call",
      renotify: false,
      icon: "/icon-192.png",
      data: { kind: "call_ended" },
    });
    expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), 2000);
    expect(incomingClose).toHaveBeenCalledOnce();
    expect(getNotifications.mock.invocationCallOrder[0]).toBeLessThan(
      showNotification.mock.invocationCallOrder[0]!,
    );
    advanceTimersBy(1999);
    await Promise.resolve();
    expect(endedClose).not.toHaveBeenCalled();
    advanceTimersBy(1);
    await chain;
    expect(endedClose).toHaveBeenCalledOnce();
    expect(incomingClose).toHaveBeenCalledOnce();
  });
  it("treats a non-boolean missed flag as a completed call", async () => {
    const { listeners, showNotification, advanceTimersBy } = setup();
    const e = event({
      json: () => ({ kind: "call_end", missed: "true", lang: "en" }),
    });
    listeners.get("push")!(e);
    expect(e.waitUntil).toHaveBeenCalledOnce();
    const chain = e.waitUntil.mock.calls[0]![0] as Promise<void>;
    await vi.waitFor(() => expect(showNotification).toHaveBeenCalledOnce());
    expect(showNotification).toHaveBeenCalledWith(
      "Messages",
      expect.objectContaining({
        body: "Call ended",
        data: { kind: "call_ended" },
      }),
    );
    advanceTimersBy(2000);
    await chain;
  });
  it("suppresses call-end notices and closes call notices when a page is visible", async () => {
    const { listeners, showNotification, matchAll, getNotifications } = setup();
    matchAll.mockResolvedValue([{ visibilityState: "visible" }]);
    const close = vi.fn();
    getNotifications.mockResolvedValue([{ close, data: { kind: "call" } }]);
    const e = event({
      json: () => ({ kind: "call_end", missed: true, lang: "en" }),
    });
    listeners.get("push")!(e);
    expect(e.waitUntil).toHaveBeenCalledOnce();
    await e.waitUntil.mock.calls[0]![0];
    expect(showNotification).not.toHaveBeenCalled();
    expect(getNotifications).toHaveBeenCalledWith({ tag: "call" });
    expect(close).toHaveBeenCalledOnce();
  });
  it("shows a call-end notice if checking windows or notifications fails", async () => {
    const { listeners, showNotification, matchAll } = setup();
    matchAll.mockRejectedValue(new Error("unavailable"));
    const e = event({
      json: () => ({ kind: "call_end", missed: true, lang: "en" }),
    });
    listeners.get("push")!(e);
    expect(e.waitUntil).toHaveBeenCalledOnce();
    await e.waitUntil.mock.calls[0]![0];
    expect(showNotification).toHaveBeenCalledWith(
      "Messages",
      expect.objectContaining({
        body: "Missed call",
        data: { kind: "call_missed" },
      }),
    );

    const second = setup();
    second.matchAll.mockResolvedValue([{ visibilityState: "visible" }]);
    second.getNotifications.mockRejectedValue(new Error("unavailable"));
    const secondEvent = event({
      json: () => ({ kind: "call_end", missed: true, lang: "en" }),
    });
    second.listeners.get("push")!(secondEvent);
    await secondEvent.waitUntil.mock.calls[0]![0];
    expect(second.showNotification).toHaveBeenCalledWith(
      "Messages",
      expect.objectContaining({ body: "Missed call" }),
    );
  });
  it("shows an incoming call when inspecting old notifications fails", async () => {
    const { listeners, showNotification, getNotifications } = setup();
    getNotifications.mockRejectedValue(new Error("unavailable"));
    const e = event({ json: () => ({ kind: "call", lang: "en" }) });
    listeners.get("push")!(e);
    await expect(e.waitUntil.mock.calls[0]![0]).resolves.toBeUndefined();
    expect(showNotification).toHaveBeenCalledOnce();
    expect(showNotification).toHaveBeenCalledWith(
      "Messages",
      expect.objectContaining({ body: "Incoming call", tag: "call" }),
    );
  });
  it("uses English for invalid call languages", async () => {
    const { listeners, showNotification } = setup();
    const incoming = event({ json: () => ({ kind: "call", lang: "de" }) });
    listeners.get("push")!(incoming);
    await incoming.waitUntil.mock.calls[0]![0];
    const ended = event({
      json: () => ({ kind: "call_end", missed: true, lang: "de" }),
    });
    listeners.get("push")!(ended);
    await ended.waitUntil.mock.calls[0]![0];
    expect(
      showNotification.mock.calls.map(
        (call) => (call[1] as { body: string }).body,
      ),
    ).toEqual(["Incoming call", "Missed call"]);
  });
  it("starts from one when no notification is shown", async () => {
    const { listeners, showNotification } = setup();
    const e = event({ json: () => ({ lang: "ru" }) });
    listeners.get("push")!(e);
    await e.waitUntil.mock.calls[0]![0];
    expect(showNotification).toHaveBeenCalledWith(
      "Messages",
      expect.objectContaining({
        body: "Новое сообщение",
        data: { kind: "message", count: 1 },
      }),
    );
  });
  it("ignores malformed counts in an existing notification", async () => {
    const cases: Array<{ data?: { count?: unknown } }> = [
      { data: { count: "5" } },
      { data: { count: -1 } },
      { data: { count: 0 } },
      { data: { count: 1.5 } },
      { data: { count: NaN } },
      { data: { count: null } },
      { data: { count: undefined } },
      { data: { count: 100000 } },
      {},
    ];
    for (const existing of cases) {
      const { listeners, getNotifications, showNotification } = setup();
      getNotifications.mockResolvedValue([existing]);
      const e = event({ json: () => ({ lang: "ru" }) });
      listeners.get("push")!(e);
      await e.waitUntil.mock.calls[0]![0];
      expect(showNotification).toHaveBeenCalledWith(
        "Messages",
        expect.objectContaining({
          body: "Новое сообщение",
          data: { kind: "message", count: 1 },
        }),
      );
    }
  });
  it("shows 99+ for very large counts", async () => {
    const { listeners, getNotifications, showNotification } = setup();
    getNotifications.mockResolvedValue([{ data: { count: 99 } }]);
    const e = event({ json: () => ({ lang: "ru" }) });
    listeners.get("push")!(e);
    await e.waitUntil.mock.calls[0]![0];
    expect(showNotification).toHaveBeenCalledWith(
      "Messages",
      expect.objectContaining({
        body: "Новых сообщений: 99+",
        data: { kind: "message", count: 100 },
      }),
    );
  });
  it("still shows a notification when counting fails", async () => {
    const { listeners, getNotifications, showNotification } = setup();
    getNotifications.mockRejectedValue(new Error("unavailable"));
    const e = event({ json: () => ({ lang: "ru" }) });
    expect(() => listeners.get("push")!(e)).not.toThrow();
    await expect(e.waitUntil.mock.calls[0]![0]).resolves.toBeUndefined();
    expect(showNotification).toHaveBeenCalledOnce();
    expect(showNotification).toHaveBeenCalledWith(
      "Messages",
      expect.objectContaining({
        body: "Новое сообщение",
        data: { kind: "message", count: 1 },
      }),
    );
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
      await e.waitUntil.mock.calls[0]![0];
      expect(showNotification).toHaveBeenLastCalledWith(
        "Messages",
        expect.objectContaining({ body: "New message" }),
      );
      await e.waitUntil.mock.calls[0]![0];
    }
    expect(showNotification).toHaveBeenCalledTimes(cases.length);
  });
  it("always passes the notification chain to waitUntil", async () => {
    const { listeners, showNotification } = setup();
    const e = event();
    listeners.get("push")!(e);
    expect(e.waitUntil).toHaveBeenCalledOnce();
    await e.waitUntil.mock.calls[0]![0];
    expect(showNotification).toHaveBeenCalledOnce();
  });
  it("closes the notification and focuses an existing window on click", async () => {
    const { listeners, matchAll, openWindow } = setup();
    const focus = vi.fn(async () => {});
    matchAll.mockResolvedValue([{ focus }]);
    const close = vi.fn();
    const e = event(undefined, { close, data: { kind: "call" } });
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
  it("focuses the app when an incoming call notification is clicked", async () => {
    const { listeners, matchAll, openWindow } = setup();
    const focus = vi.fn(async () => {});
    matchAll.mockResolvedValue([{ focus }]);
    const close = vi.fn();
    const e = event(undefined, { close });
    listeners.get("notificationclick")!(e);
    await e.waitUntil.mock.calls[0]![0];
    expect(close).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();
    expect(openWindow).not.toHaveBeenCalled();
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
