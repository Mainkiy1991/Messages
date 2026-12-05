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
    self.registration.showNotification(TITLE, {
      body: BODY[lang],
      tag: "msg",
      renotify: true,
      icon: "/icon-192.png",
      data: { kind: "message" },
    }),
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
