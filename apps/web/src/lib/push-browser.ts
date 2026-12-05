import {
  deletePushSubscription,
  getPushConfig,
  putPushSubscription,
} from "./api.js";
import type { Language } from "../i18n.js";
import {
  browserPushEnv,
  createPushClient,
  getPushSupport,
  type PushClient,
} from "./push.js";

type BrowserPushEnvironment = {
  serviceWorker?: {
    getRegistration(
      scope: string,
    ): Promise<ServiceWorkerRegistration | undefined>;
    ready: Promise<ServiceWorkerRegistration>;
  };
  readyTimeoutMs?: number;
};

type ClientRegistration = Awaited<
  ReturnType<Parameters<typeof createPushClient>[0]["registration"]>
>;

function clientRegistration(
  env: BrowserPushEnvironment,
): Promise<ClientRegistration> {
  return getPushRegistration(env) as unknown as Promise<ClientRegistration>;
}

function defaultServiceWorker() {
  try {
    return typeof navigator === "undefined"
      ? undefined
      : navigator.serviceWorker;
  } catch {
    return undefined;
  }
}

export async function getPushRegistration(
  env: BrowserPushEnvironment = {},
): Promise<ServiceWorkerRegistration> {
  const serviceWorker = env.serviceWorker ?? defaultServiceWorker();
  if (!serviceWorker) throw new Error("Service worker is unavailable");
  try {
    const existing = await serviceWorker.getRegistration("/");
    if (existing) return existing;
  } catch {
    // Wait for the browser's active registration below.
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      serviceWorker.ready,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Service worker registration timed out")),
          env.readyTimeoutMs ?? 5_000,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createBrowserPushClient(
  runAuthorized: <T>(fn: (token: string) => Promise<T>) => Promise<T>,
  env: BrowserPushEnvironment = {},
): PushClient {
  return createPushClient({
    support: () => getPushSupport(browserPushEnv()),
    permission: () =>
      typeof Notification === "undefined" ? "default" : Notification.permission,
    requestPermission: () => Notification.requestPermission(),
    registration: () => clientRegistration(env),
    api: {
      getConfig: () => runAuthorized((token) => getPushConfig(token)),
      put: (body) => runAuthorized((token) => putPushSubscription(token, body)),
      remove: () => runAuthorized((token) => deletePushSubscription(token)),
    },
  });
}

export async function clearPushSubscriptionLocal(
  env: BrowserPushEnvironment = {},
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const client = createPushClient({
      support: () => getPushSupport(browserPushEnv()),
      permission: () =>
        typeof Notification === "undefined"
          ? "default"
          : Notification.permission,
      requestPermission: () => Notification.requestPermission(),
      registration: () => clientRegistration(env),
      api: {
        getConfig: async () => {
          throw new Error("Server calls are disabled");
        },
        put: async () => {
          throw new Error("Server calls are disabled");
        },
        remove: async () => {
          throw new Error("Server calls are disabled");
        },
      },
    });
    await Promise.race([
      client.clearLocal(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 3_000);
      }),
    ]);
  } catch {
    // Local cleanup must never interrupt logout or sign-in.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function refreshPushLanguage(
  controller: {
    runAuthorized: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  },
  lang: Language,
): Promise<void> {
  try {
    const client = createBrowserPushClient(
      controller.runAuthorized.bind(controller),
    );
    await client.refreshLanguage(lang);
  } catch {
    // Language refresh must not interrupt a language change or startup.
  }
}
