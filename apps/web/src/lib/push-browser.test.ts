import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getPushConfig,
  putPushSubscription,
  deletePushSubscription,
} from "./api.js";
import {
  clearPushSubscriptionLocal,
  createBrowserPushClient,
  getPushRegistration,
  refreshPushLanguage,
} from "./push-browser.js";

vi.mock("./api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api.js")>();
  return {
    ...actual,
    getPushConfig: vi.fn(async () => ({ enabled: true, publicKey: "AQID" })),
    putPushSubscription: vi.fn(async () => undefined),
    deletePushSubscription: vi.fn(async () => undefined),
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function registration(
  subscription: unknown = null,
  active: boolean = true,
): ServiceWorkerRegistration {
  return {
    ...(active ? { active: {} } : {}),
    pushManager: {
      getSubscription: vi.fn(async () => subscription),
      subscribe: vi.fn(async () => subscription),
    },
  } as unknown as ServiceWorkerRegistration;
}
function browserEnv(
  reg: ServiceWorkerRegistration,
  ready: Promise<ServiceWorkerRegistration> = Promise.resolve(reg),
) {
  const sw = { getRegistration: vi.fn(async () => reg), ready };
  vi.stubGlobal("navigator", {
    serviceWorker: sw,
    userAgent: "Chrome",
    maxTouchPoints: 0,
  });
  vi.stubGlobal("window", {
    PushManager: function PushManager() {},
    Notification: {},
    matchMedia: () => ({ matches: false }),
  });
  vi.stubGlobal("Notification", {
    permission: "granted",
    requestPermission: async () => "granted",
  });
  return { serviceWorker: sw };
}
describe("browser push client", () => {
  it("uses an existing service worker registration", async () => {
    const reg = registration();
    const env = browserEnv(
      reg,
      new Promise<ServiceWorkerRegistration>(() => {}),
    );
    await expect(getPushRegistration(env)).resolves.toBe(reg);
    expect(env.serviceWorker.getRegistration).toHaveBeenCalledWith("/");
  });
  it("waits for the service worker to become active before using a registration", async () => {
    const existing = registration(null, false);
    const ready = registration();
    const env = {
      serviceWorker: {
        getRegistration: vi.fn(async () => existing),
        ready: Promise.resolve(ready),
      },
    };
    await expect(getPushRegistration(env)).resolves.toBe(ready);
  });
  it("uses an inactive registration when clearing the local subscription", async () => {
    const reg = registration(null, false);
    const env = browserEnv(
      reg,
      new Promise<ServiceWorkerRegistration>(() => {}),
    );
    await expect(
      getPushRegistration({ ...env, waitForReady: false }),
    ).resolves.toBe(reg);
  });
  it("waits for a registration that is still installing", async () => {
    const reg = registration();
    let resolve!: (value: ServiceWorkerRegistration) => void;
    const ready = new Promise<ServiceWorkerRegistration>((r) => {
      resolve = r;
    });
    const env = {
      serviceWorker: { getRegistration: async () => undefined, ready },
    };
    const result = getPushRegistration(env);
    resolve(reg);
    await expect(result).resolves.toBe(reg);
  });
  it("gives up when no service worker becomes ready", async () => {
    const never = new Promise<ServiceWorkerRegistration>(() => {});
    await expect(
      getPushRegistration({
        serviceWorker: { getRegistration: async () => undefined, ready: never },
        readyTimeoutMs: 10,
      }),
    ).rejects.toThrow();
  });
  it("sends push API calls through the authorized runner", async () => {
    const sub = {
      toJSON: () => ({
        endpoint: "https://push.invalid/e",
        keys: { p256dh: "p", auth: "a" },
      }),
      unsubscribe: async () => true,
    };
    const reg = registration(sub);
    browserEnv(reg);
    const calls: string[] = [];
    const client = createBrowserPushClient(async (fn) => {
      calls.push("token");
      return fn("secret-token");
    });
    await client.status();
    await client.enable("en");
    await client.disable();
    expect(calls.length).toBeGreaterThanOrEqual(4);
    expect(getPushConfig).toHaveBeenCalledWith("secret-token");
    expect(putPushSubscription).toHaveBeenCalledWith(
      "secret-token",
      expect.objectContaining({ endpoint: "https://push.invalid/e" }),
    );
    expect(deletePushSubscription).toHaveBeenCalledWith("secret-token");
  });
  it("clears the local subscription without any server call", async () => {
    const sub = { unsubscribe: vi.fn(async () => true) };
    const reg = registration(sub);
    const env = browserEnv(reg);
    const run = vi.fn(async (fn) => fn("token"));
    await clearPushSubscriptionLocal(env);
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(deletePushSubscription).not.toHaveBeenCalled();
  });
  it("never hangs when clearing the local subscription", async () => {
    vi.useFakeTimers();
    const env = {
      serviceWorker: {
        getRegistration: async () => undefined,
        ready: new Promise<ServiceWorkerRegistration>(() => {}),
      },
    };
    const done = clearPushSubscriptionLocal(env);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(done).resolves.toBeUndefined();
  });
  it("never throws when the browser has no push support", async () => {
    vi.stubGlobal("navigator", undefined);
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("Notification", undefined);
    await expect(clearPushSubscriptionLocal()).resolves.toBeUndefined();
  });
  it("reads the notification permission safely", async () => {
    const reg = registration();
    browserEnv(reg);
    vi.stubGlobal("Notification", undefined);
    const client = createBrowserPushClient(async (fn) => fn("token"));
    await expect(client.status()).resolves.toMatchObject({
      permission: "default",
    });
  });
  it("refreshes the subscription language through the authorized runner", async () => {
    const actual = await vi.importActual<typeof import("./api.js")>("./api.js");
    const sub = {
      toJSON: () => ({
        endpoint: "https://push.invalid/refresh",
        keys: { p256dh: "p256dh", auth: "auth" },
      }),
    };
    const reg = registration(sub);
    const requests: { input: RequestInfo | URL; init?: RequestInit }[] = [];
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ input, init });
        return new Response(null, { status: 204 });
      },
    );
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", fetcher);
    vi.mocked(putPushSubscription).mockImplementation((token, body) =>
      actual.putPushSubscription(token, body),
    );
    try {
      await refreshPushLanguage(
        { runAuthorized: (fn) => fn("token-1") },
        "uk",
        {
          support: () => "supported",
          permission: () => "granted",
          serviceWorker: {
            getRegistration: async () => reg,
            ready: new Promise<ServiceWorkerRegistration>(() => {}),
          },
        },
      );
      expect(fetcher).toHaveBeenCalledTimes(1);
      const request = requests[0]!;
      expect(new URL(String(request.input)).pathname).toBe(
        "/push/subscription",
      );
      expect(request.init?.method).toBe("PUT");
      expect(new Headers(request.init?.headers).get("Authorization")).toBe(
        "Bearer token-1",
      );
      expect(JSON.parse(String(request.init?.body))).toMatchObject({
        endpoint: "https://push.invalid/refresh",
        lang: "uk",
      });
    } finally {
      vi.mocked(putPushSubscription).mockImplementation(async () => undefined);
      vi.stubGlobal("fetch", originalFetch);
    }
  });
  it("does not throw when refreshing the push language fails", async () => {
    const sub = {
      toJSON: () => ({
        endpoint: "https://push.invalid/fail",
        keys: { p256dh: "p", auth: "a" },
      }),
    };
    const reg = registration(sub);
    await expect(
      refreshPushLanguage(
        {
          runAuthorized: async () => {
            throw new Error("offline");
          },
        },
        "en",
        {
          support: () => "supported",
          permission: () => "granted",
          serviceWorker: {
            getRegistration: async () => reg,
            ready: Promise.resolve(reg),
          },
        },
      ),
    ).resolves.toBeUndefined();
  });
  it("does not wait for a service worker that is not registered when clearing", async () => {
    vi.useFakeTimers();
    try {
      let settled = false;
      const done = clearPushSubscriptionLocal({
        serviceWorker: {
          getRegistration: async () => undefined,
          ready: new Promise<ServiceWorkerRegistration>(() => {}),
        },
      }).then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(true);
      await done;
    } finally {
      vi.useRealTimers();
    }
  });
});
