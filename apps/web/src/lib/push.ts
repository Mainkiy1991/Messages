import type { PushSubscriptionBody } from "./api.js";

export type PushSupport = "supported" | "unsupported" | "needs_home_screen";
type PushLang = "ru" | "en" | "uk";

export type PushEnv = {
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  userAgent: string;
  maxTouchPoints: number;
  standalone: boolean;
};

export function browserPushEnv(): PushEnv {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const win = typeof window === "undefined" ? undefined : window;
  let standalone = false;
  try {
    standalone = Boolean(
      win?.matchMedia?.("(display-mode: standalone)").matches,
    );
  } catch {
    // Feature detection must remain safe in restricted browser contexts.
  }
  try {
    standalone ||= Boolean(
      (nav as (Navigator & { standalone?: boolean }) | undefined)?.standalone,
    );
  } catch {
    // Access to browser properties can be blocked by the environment.
  }
  return {
    hasServiceWorker: Boolean(nav && "serviceWorker" in nav),
    hasPushManager: Boolean(win && "PushManager" in win),
    hasNotification: Boolean(win && "Notification" in win),
    userAgent: nav?.userAgent ?? "",
    maxTouchPoints: nav?.maxTouchPoints ?? 0,
    standalone,
  };
}

export function getPushSupport(env: PushEnv): PushSupport {
  const ios =
    /iPhone|iPad|iPod/iu.test(env.userAgent) ||
    (/Macintosh/iu.test(env.userAgent) && env.maxTouchPoints > 1);
  if (ios && !env.standalone) return "needs_home_screen";
  if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification)
    return "unsupported";
  return "supported";
}

export function urlBase64ToUint8Array(value: string): Uint8Array {
  const base64 = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

type PushSubscriptionJson = {
  endpoint?: string;
  keys?: Record<string, string>;
};
type PushSub = {
  toJSON(): PushSubscriptionJson;
  unsubscribe(): Promise<boolean>;
  options?: { applicationServerKey?: ArrayBuffer | null };
};

export function subscriptionToBody(
  subscription: { toJSON(): PushSubscriptionJson },
  lang: PushLang,
): PushSubscriptionBody | null {
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) return null;
  return { endpoint: json.endpoint, keys: { p256dh, auth }, lang };
}

export type PushStatus = {
  support: PushSupport;
  permission: NotificationPermission;
  serverEnabled: boolean | null;
  subscribed: boolean;
};
export type PushEnableResult =
  "enabled" | "denied" | "dismissed" | "unavailable" | "failed";

export type PushClient = ReturnType<typeof createPushClient>;

type PushClientDependencies = {
  support(): PushSupport;
  permission(): NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  registration(): Promise<{
    pushManager: {
      getSubscription(): Promise<PushSub | null>;
      subscribe(options: {
        userVisibleOnly: true;
        applicationServerKey: Uint8Array;
      }): Promise<PushSub>;
    };
  }>;
  api: {
    getConfig(): Promise<{ enabled: boolean; publicKey?: string }>;
    put(body: PushSubscriptionBody): Promise<void>;
    remove(): Promise<void>;
  };
};

function sameKey(left: ArrayBuffer | null | undefined, right: Uint8Array) {
  if (!left) return false;
  const bytes = new Uint8Array(left);
  return (
    bytes.length === right.length &&
    bytes.every((value, i) => value === right[i])
  );
}

export function createPushClient(deps: PushClientDependencies) {
  const safeSupport = (): PushSupport => {
    try {
      return deps.support();
    } catch {
      return "unsupported";
    }
  };
  const safePermission = (): NotificationPermission => {
    try {
      return deps.permission();
    } catch {
      return "default";
    }
  };
  const unsubscribe = async (subscription: PushSub | null) => {
    if (!subscription) return;
    try {
      await subscription.unsubscribe();
    } catch {
      // Local cleanup is best effort.
    }
  };

  return {
    async status(): Promise<PushStatus> {
      const support = safeSupport();
      if (support !== "supported")
        return {
          support,
          permission: "default",
          serverEnabled: null,
          subscribed: false,
        };
      const permission = safePermission();
      let subscribed = false;
      try {
        subscribed = Boolean(
          await (await deps.registration()).pushManager.getSubscription(),
        );
      } catch {
        subscribed = false;
      }
      let serverEnabled: boolean | null = null;
      try {
        serverEnabled = (await deps.api.getConfig()).enabled;
      } catch {
        serverEnabled = null;
      }
      return { support, permission, serverEnabled, subscribed };
    },

    async enable(lang: PushLang): Promise<PushEnableResult> {
      let created: PushSub | null = null;
      try {
        if (safeSupport() !== "supported") return "unavailable";
        let config: { enabled: boolean; publicKey?: string };
        try {
          config = await deps.api.getConfig();
        } catch {
          return "failed";
        }
        if (!config.enabled || !config.publicKey) return "unavailable";
        let permission = safePermission();
        if (permission === "denied") return "denied";
        if (permission === "default") {
          permission = await deps.requestPermission();
          if (permission === "denied") return "denied";
          if (permission !== "granted") return "dismissed";
        } else if (permission !== "granted") {
          return "dismissed";
        }

        const registration = await deps.registration();
        let subscription = await registration.pushManager.getSubscription();
        const applicationServerKey = urlBase64ToUint8Array(config.publicKey);
        if (
          subscription?.options?.applicationServerKey &&
          !sameKey(
            subscription.options.applicationServerKey,
            applicationServerKey,
          )
        ) {
          await subscription.unsubscribe();
          subscription = null;
        }
        if (!subscription) {
          created = await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey,
          });
          subscription = created;
        }
        const body = subscriptionToBody(subscription, lang);
        if (!body) {
          await unsubscribe(created);
          return "failed";
        }
        try {
          await deps.api.put(body);
        } catch {
          await unsubscribe(created);
          return "failed";
        }
        return "enabled";
      } catch {
        await unsubscribe(created);
        return "failed";
      }
    },

    async disable(): Promise<void> {
      try {
        await unsubscribe(
          await (await deps.registration()).pushManager.getSubscription(),
        );
      } catch {
        // The server removal is independent from local cleanup.
      }
      try {
        await deps.api.remove();
      } catch {
        // Disabling is best effort on both sides.
      }
    },

    async refreshLanguage(lang: PushLang): Promise<void> {
      try {
        if (safeSupport() !== "supported" || safePermission() !== "granted")
          return;
        const subscription = await (
          await deps.registration()
        ).pushManager.getSubscription();
        if (!subscription) return;
        const body = subscriptionToBody(subscription, lang);
        if (body) await deps.api.put(body);
      } catch {
        // Language refresh must never interrupt the caller.
      }
    },

    async clearLocal(): Promise<void> {
      try {
        await unsubscribe(
          await (await deps.registration()).pushManager.getSubscription(),
        );
      } catch {
        // Local cleanup is best effort.
      }
    },
  };
}
