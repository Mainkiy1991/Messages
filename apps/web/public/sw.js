// Service worker notification and click handling.
const TITLE = "Messages";
const BODY = {
  ru: "Новое сообщение",
  en: "New message",
  uk: "Нове повідомлення",
};
const CALL_INCOMING = {
  ru: "Входящий звонок",
  en: "Incoming call",
  uk: "Вхідний дзвінок",
};
const CALL_MISSED = {
  ru: "Пропущенный звонок",
  en: "Missed call",
  uk: "Пропущений дзвінок",
};
const CALL_ENDED = {
  ru: "Звонок завершён",
  en: "Call ended",
  uk: "Дзвінок завершено",
};
const CALL_ENDED_VISIBLE_MS = 2000;

async function closeCallNotifications() {
  try {
    const notifications = await self.registration.getNotifications({
      tag: "call",
    });
    notifications.forEach((notification) => notification.close());
  } catch {
    // Showing a new call notification must not depend on inspecting old ones.
  }
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload;
  try {
    payload = event.data.json();
  } catch {
    // Keep the generic English notification when the payload is unavailable.
  }

  if (payload?.kind === "call" || payload?.kind === "call_end") {
    const lang = Object.prototype.hasOwnProperty.call(
      CALL_INCOMING,
      payload.lang,
    )
      ? payload.lang
      : "en";
    event.waitUntil(
      (async () => {
        if (payload.kind === "call") {
          await closeCallNotifications();
          await self.registration.showNotification(TITLE, {
            body: CALL_INCOMING[lang],
            tag: "call",
            renotify: true,
            icon: "/icon-192.png",
            data: { kind: "call" },
          });
          return;
        }

        let visible = false;
        try {
          const windows = await self.clients.matchAll({
            type: "window",
            includeUncontrolled: true,
          });
          visible = windows.some(
            (client) => client.visibilityState === "visible",
          );
        } catch {
          // If visibility cannot be determined, show a notification.
        }

        if (visible) {
          try {
            const notifications = await self.registration.getNotifications({
              tag: "call",
            });
            notifications.forEach((notification) => notification.close());
            return;
          } catch {
            // If notifications cannot be inspected, show the call end notice.
          }
        }

        if (payload.missed === true) {
          await closeCallNotifications();
          await self.registration.showNotification(TITLE, {
            body: CALL_MISSED[lang],
            tag: "call",
            renotify: false,
            icon: "/icon-192.png",
            data: { kind: "call_missed" },
          });
          return;
        }

        await closeCallNotifications();
        await self.registration.showNotification(TITLE, {
          body: CALL_ENDED[lang],
          tag: "call",
          renotify: false,
          icon: "/icon-192.png",
          data: { kind: "call_ended" },
        });
        await new Promise((resolve) =>
          setTimeout(resolve, CALL_ENDED_VISIBLE_MS),
        );
        try {
          const notifications = await self.registration.getNotifications({
            tag: "call",
          });
          notifications
            .filter((notification) => notification.data?.kind === "call_ended")
            .forEach((notification) => notification.close());
        } catch {
          // The timed close is best effort.
        }
      })(),
    );
    return;
  }

  let lang = "en";
  if (
    payload !== null &&
    typeof payload === "object" &&
    Object.prototype.hasOwnProperty.call(BODY, payload.lang) &&
    (!("kind" in payload) || payload.kind === "message")
  ) {
    lang = payload.lang;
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
