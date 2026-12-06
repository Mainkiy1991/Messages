// Service worker notification and click handling.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

const TITLE = "Messages";
const BODY = {
  ru: "Новое сообщение",
  en: "New message",
  uk: "Нове повідомлення",
};

self.addEventListener("push", (event) => {
  let lang = "en";
  try {
    const payload = event.data.json();
    if (
      payload !== null &&
      typeof payload === "object" &&
      Object.prototype.hasOwnProperty.call(BODY, payload.lang) &&
      (!("kind" in payload) || payload.kind === "message")
    ) {
      lang = payload.lang;
    }
  } catch {
    // Keep the generic English notification when the payload is unavailable.
  }
  event.waitUntil(
    (async () => {
      let previous = 0;
      try {
        const list = await self.registration.getNotifications({ tag: "msg" });
        const c = list[0]?.data?.count;
        if (Number.isInteger(c) && c > 0 && c < 100000) previous = c;
      } catch {
        // Still show a generic notification when counting is unavailable.
      }
      const count = previous + 1;
      const displayedCount = count <= 99 ? String(count) : "99+";
      const body =
        count === 1
          ? BODY[lang]
          : {
              ru: "Новых сообщений: " + displayedCount,
              en: displayedCount + " new messages",
              uk: "Нових повідомлень: " + displayedCount,
            }[lang];
      await self.registration.showNotification(TITLE, {
        body,
        tag: "msg",
        renotify: true,
        icon: "/icon-192.png",
        data: { kind: "message", count },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((windows) => {
        const target = windows.find(
          (client) => typeof client.focus === "function",
        );
        if (target) return target.focus();
        return self.clients.openWindow("/");
      }),
  );
});
