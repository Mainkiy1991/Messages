import { describe, expect, it, vi } from "vitest";
import {
  createPushClient,
  getPushSupport,
  subscriptionToBody,
  urlBase64ToUint8Array,
  type PushEnv,
} from "./push.js";

const supportedEnv: PushEnv = {
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  userAgent: "Desktop",
  maxTouchPoints: 0,
  standalone: false,
};
const publicKey =
  "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QEE";
const keyBytes = Uint8Array.from({ length: 65 }, (_, index) => index + 1);

function makeSubscription(
  options: { applicationServerKey?: ArrayBuffer | null } = {
    applicationServerKey: keyBytes.buffer,
  },
  json: { endpoint?: string; keys?: Record<string, string> } = {
    endpoint: "https://push.example/subscription",
    keys: { p256dh: "p256dh-key", auth: "auth-key" },
  },
) {
  return {
    toJSON: () => json,
    unsubscribe: vi.fn(async () => true),
    options,
  };
}

function makeDeps(overrides: Record<string, unknown> = {}) {
  const subscription = makeSubscription();
  const getSubscription = vi.fn(async () => subscription as never);
  const subscribe = vi.fn(async () => makeSubscription() as never);
  const registration = vi.fn(async () => ({
    pushManager: { getSubscription, subscribe },
  }));
  const getConfig = vi.fn(async () => ({ enabled: true, publicKey }));
  const put = vi.fn(async () => {});
  const remove = vi.fn(async () => {});
  const support = vi.fn(() => "supported" as const);
  const permission = vi.fn(() => "granted" as NotificationPermission);
  const requestPermission = vi.fn(
    async () => "granted" as NotificationPermission,
  );
  const deps = {
    support,
    permission,
    requestPermission,
    registration,
    api: { getConfig, put, remove },
    ...overrides,
  } as Parameters<typeof createPushClient>[0];
  return {
    client: createPushClient(deps),
    deps,
    subscription,
    getSubscription,
    subscribe,
    registration,
    getConfig,
    put,
    remove,
    support,
    permission,
    requestPermission,
  };
}

describe("getPushSupport", () => {
  it("reports support when all browser features exist", () => {
    expect(getPushSupport(supportedEnv)).toBe("supported");
  });
  it("reports unsupported when PushManager is missing", () => {
    expect(getPushSupport({ ...supportedEnv, hasPushManager: false })).toBe(
      "unsupported",
    );
  });
  it("asks an iPhone browser tab to use the home screen", () => {
    expect(getPushSupport({ ...supportedEnv, userAgent: "iPhone" })).toBe(
      "needs_home_screen",
    );
  });
  it("supports an iPhone opened from the home screen", () => {
    expect(
      getPushSupport({
        ...supportedEnv,
        userAgent: "iPhone",
        standalone: true,
      }),
    ).toBe("supported");
  });
  it("treats a desktop-mode iPad outside the home screen as iOS", () => {
    expect(
      getPushSupport({
        ...supportedEnv,
        userAgent: "Macintosh",
        maxTouchPoints: 5,
      }),
    ).toBe("needs_home_screen");
  });
  it("treats a desktop Mac without touch as a normal browser", () => {
    const desktopMac = { ...supportedEnv, userAgent: "Macintosh" };
    expect(getPushSupport(desktopMac)).toBe("supported");
    expect(getPushSupport({ ...desktopMac, maxTouchPoints: 1 })).toBe(
      "supported",
    );
  });
});

describe("urlBase64ToUint8Array", () => {
  it("decodes url-safe base64 without padding", () => {
    expect([...urlBase64ToUint8Array(publicKey)]).toEqual([...keyBytes]);
  });
});

describe("subscriptionToBody", () => {
  it("builds the server body from a subscription", () => {
    expect(subscriptionToBody(makeSubscription(), "uk")).toEqual({
      endpoint: "https://push.example/subscription",
      keys: { p256dh: "p256dh-key", auth: "auth-key" },
      lang: "uk",
    });
  });
  it("rejects subscriptions without keys", () => {
    expect(
      subscriptionToBody(
        makeSubscription(undefined, {
          endpoint: "endpoint",
          keys: { p256dh: "key" },
        }),
        "en",
      ),
    ).toBeNull();
    expect(
      subscriptionToBody(
        makeSubscription(undefined, { keys: { p256dh: "key", auth: "auth" } }),
        "en",
      ),
    ).toBeNull();
  });
});

describe("push status", () => {
  it("does not touch the browser or server when push is unsupported", async () => {
    const { client, registration, getConfig, permission } = makeDeps({
      support: () => "unsupported",
    });
    expect(await client.status()).toEqual({
      support: "unsupported",
      permission: "default",
      serverEnabled: null,
      subscribed: false,
    });
    expect(registration).not.toHaveBeenCalled();
    expect(getConfig).not.toHaveBeenCalled();
    expect(permission).not.toHaveBeenCalled();
  });
  it("reports subscription and server state", async () => {
    const { client } = makeDeps();
    expect(await client.status()).toEqual({
      support: "supported",
      permission: "granted",
      serverEnabled: true,
      subscribed: true,
    });
  });
  it("reports unknown server state when the config request fails", async () => {
    const { client } = makeDeps({
      api: {
        getConfig: async () => {
          throw new Error("offline");
        },
        put: vi.fn(),
        remove: vi.fn(),
      },
    });
    expect(await client.status()).toMatchObject({
      support: "supported",
      serverEnabled: null,
      subscribed: true,
    });
  });
});

describe("enable push", () => {
  it("enables push after asking for permission", async () => {
    const created = makeSubscription();
    const subscribe = vi.fn(async () => created);
    const registration = async () => ({
      pushManager: {
        getSubscription: async () => null,
        subscribe,
      },
    });
    const { client, put, requestPermission } = makeDeps({
      permission: () => "default",
      registration,
    });
    expect(await client.enable("ru")).toBe("enabled");
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: keyBytes,
    });
    expect(put).toHaveBeenCalledWith({
      endpoint: "https://push.example/subscription",
      keys: { p256dh: "p256dh-key", auth: "auth-key" },
      lang: "ru",
    });
  });
  it("does not ask again when permission is already granted", async () => {
    const { client, requestPermission } = makeDeps();
    expect(await client.enable("en")).toBe("enabled");
    expect(requestPermission).not.toHaveBeenCalled();
  });
  it("returns denied without subscribing when permission is denied", async () => {
    const denied = makeDeps({ permission: () => "denied" });
    expect(await denied.client.enable("en")).toBe("denied");
    expect(denied.subscribe).not.toHaveBeenCalled();
    const declined = makeDeps({
      permission: () => "default",
      requestPermission: async () => "denied",
    });
    expect(await declined.client.enable("en")).toBe("denied");
    expect(declined.subscribe).not.toHaveBeenCalled();
  });
  it("returns dismissed when the prompt is closed", async () => {
    const { client, subscribe } = makeDeps({
      permission: () => "default",
      requestPermission: async () => "default",
    });
    expect(await client.enable("en")).toBe("dismissed");
    expect(subscribe).not.toHaveBeenCalled();
  });
  it("returns unavailable when the server config has no public key", async () => {
    const { client, requestPermission, subscribe, put } = makeDeps({
      api: {
        getConfig: async () => ({ enabled: true }),
        put: vi.fn(),
        remove: vi.fn(),
      },
      permission: () => "default",
    });
    expect(await client.enable("en")).toBe("unavailable");
    expect(requestPermission).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
  it("returns unavailable without asking when the server has push disabled", async () => {
    const { client, requestPermission } = makeDeps({
      api: {
        getConfig: async () => ({ enabled: false }),
        put: vi.fn(),
        remove: vi.fn(),
      },
      permission: () => "default",
    });
    expect(await client.enable("en")).toBe("unavailable");
    expect(requestPermission).not.toHaveBeenCalled();
  });
  it("rolls back a new subscription when the server rejects it", async () => {
    const created = makeSubscription();
    const { client } = makeDeps({
      registration: async () => ({
        pushManager: {
          getSubscription: async () => null,
          subscribe: async () => created,
        },
      }),
      api: {
        getConfig: async () => ({ enabled: true, publicKey }),
        put: async () => {
          throw new Error("server");
        },
        remove: vi.fn(),
      },
    });
    expect(await client.enable("en")).toBe("failed");
    expect(created.unsubscribe).toHaveBeenCalledOnce();
  });
  it("reuses an existing subscription with the same key", async () => {
    const { client, subscribe, put } = makeDeps();
    expect(await client.enable("uk")).toBe("enabled");
    expect(subscribe).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledOnce();
  });
  it("replaces an existing subscription whose key has a different length", async () => {
    const old = makeSubscription({
      applicationServerKey: keyBytes.slice(0, -1).buffer,
    });
    const created = makeSubscription();
    const subscribe = vi.fn(async () => created);
    const registration = async () => ({
      pushManager: { getSubscription: async () => old, subscribe },
    });
    const { client, put } = makeDeps({ registration });
    expect(await client.enable("en")).toBe("enabled");
    expect(old.unsubscribe).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledWith({
      endpoint: "https://push.example/subscription",
      keys: { p256dh: "p256dh-key", auth: "auth-key" },
      lang: "en",
    });
  });
  it("unsubscribes a new subscription that has no keys", async () => {
    const created = makeSubscription(undefined, {
      endpoint: "https://push.example/subscription",
    });
    const subscribe = vi.fn(async () => created);
    const registration = async () => ({
      pushManager: { getSubscription: async () => null, subscribe },
    });
    const { client, put } = makeDeps({ registration });
    expect(await client.enable("en")).toBe("failed");
    expect(created.unsubscribe).toHaveBeenCalledOnce();
    expect(put).not.toHaveBeenCalled();
  });
  it("replaces an existing subscription made with another key", async () => {
    const old = makeSubscription({
      applicationServerKey: new Uint8Array(65).buffer,
    });
    const created = makeSubscription();
    const subscribe = vi.fn(async () => created);
    const registration = async () => ({
      pushManager: { getSubscription: async () => old, subscribe },
    });
    const { client } = makeDeps({ registration });
    expect(await client.enable("en")).toBe("enabled");
    expect(old.unsubscribe).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledOnce();
  });
});

describe("disable push", () => {
  it("unsubscribes and removes the server subscription", async () => {
    const { client, subscription, remove } = makeDeps();
    await client.disable();
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
  });
  it("still unsubscribes when the server request fails", async () => {
    const { client, subscription } = makeDeps({
      api: {
        getConfig: vi.fn(),
        put: vi.fn(),
        remove: async () => {
          throw new Error("server");
        },
      },
    });
    await expect(client.disable()).resolves.toBeUndefined();
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  });
});

describe("refresh push language", () => {
  it("updates the language of an existing subscription", async () => {
    const { client, put } = makeDeps();
    await client.refreshLanguage("uk");
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ lang: "uk" }));
  });
  it("does nothing without a granted permission or a subscription", async () => {
    const denied = makeDeps({ permission: () => "default" });
    await denied.client.refreshLanguage("en");
    expect(denied.put).not.toHaveBeenCalled();
    const absent = makeDeps({
      registration: async () => ({
        pushManager: { getSubscription: async () => null, subscribe: vi.fn() },
      }),
    });
    await absent.client.refreshLanguage("en");
    expect(absent.put).not.toHaveBeenCalled();
  });
});

describe("clear local push subscription", () => {
  it("unsubscribes without calling the server and never throws", async () => {
    const sub = makeSubscription();
    sub.unsubscribe.mockRejectedValue(new Error("offline"));
    const { client, remove } = makeDeps({
      registration: async () => ({
        pushManager: { getSubscription: async () => sub, subscribe: vi.fn() },
      }),
    });
    await expect(client.clearLocal()).resolves.toBeUndefined();
    expect(sub.unsubscribe).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
  });
});
