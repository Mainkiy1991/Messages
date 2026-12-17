import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bytesToHex,
  deriveKeys,
  signKeyBinding,
  verifyDeviceRegistration,
  decryptDeviceLabel,
  generateDeviceKeys,
  userIdFromPublicKey,
  deviceIdFromPublicKey,
} from "@messages/crypto";
import { clearSession } from "../session.js";
import {
  deleteConversation,
  deleteMessage,
  eraseConversation,
  getHistoryChangedAfter,
  hideMessageRows,
  getUserKeys,
  updateMessage,
  verifyUserKeys,
  registerDevice,
  deviceLogin,
  loginWithKeys,
  getDevices,
  revokeDevice,
  revokeOtherDevices,
  getProfile,
  putProfile,
  getPushConfig,
  putPushSubscription,
  deletePushSubscription,
  putProfileShare,
  getPeerProfile,
  getProfiles,
} from "./api.js";
import { ApiError, resolveApiUrl } from "./api.js";

describe("API server address", () => {
  it("uses the configured API URL and keeps localhost as the development default", () => {
    expect(resolveApiUrl("https://messages-server.onrender.com/")).toBe(
      "https://messages-server.onrender.com",
    );
    expect(resolveApiUrl(undefined)).toBe("http://localhost:3000");
  });
});

describe("profile API", () => {
  it.each([
    [
      "getProfile",
      (f: typeof fetch) => getProfile("token", f),
      "GET",
      "/profile",
      undefined,
    ],
    [
      "putProfile",
      (f: typeof fetch) => putProfile("token", "2", "blob", f),
      "PUT",
      "/profile",
      { baseVersion: "2", blob: "blob" },
    ],
    [
      "putProfileShare",
      (f: typeof fetch) => putProfileShare("token", "peer", "wrap", f),
      "PUT",
      "/profile/shares/peer",
      { wrap: "wrap" },
    ],
    [
      "getPeerProfile",
      (f: typeof fetch) => getPeerProfile("token", "owner", f),
      "GET",
      "/profiles/owner",
      undefined,
    ],
    [
      "getProfiles",
      (f: typeof fetch) => getProfiles("token", "owner", 100, f),
      "GET",
      "/profiles?limit=100&after=owner",
      undefined,
    ],
  ] as const)(
    "%s sends its request and authorization",
    async (_name, call, method, path, body) => {
      let captured: { url: string; init?: RequestInit } | undefined;
      const fetcher: typeof fetch = async (input, init) => {
        captured = { url: String(input), init };
        return Response.json({ version: "1", blob: null });
      };
      await call(fetcher);
      expect(captured?.url.endsWith(path)).toBe(true);
      expect(captured?.init?.method ?? "GET").toBe(method);
      expect(new Headers(captured?.init?.headers).get("Authorization")).toBe(
        "Bearer token",
      );
      if (body) expect(JSON.parse(String(captured?.init?.body))).toEqual(body);
    },
  );

  it.each([
    (f: typeof fetch) => getProfile("token", f),
    (f: typeof fetch) => putProfile("token", "1", "blob", f),
    (f: typeof fetch) => putProfileShare("token", "peer", "wrap", f),
  ])("converts profile server errors into ApiError", async (call) => {
    const fetcher: typeof fetch = async () =>
      Response.json({ error: "profile_failed" }, { status: 500 });
    await expect(call(fetcher)).rejects.toMatchObject({
      name: "ApiError",
      status: 500,
      code: "profile_failed",
    });
  });
});

const keys = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);

describe("server API login", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await clearSession();
  });
  it("registers a device with the exact request fields and verifies its signature", async () => {
    const fetcher: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/auth/challenge"))
        return Response.json({
          challengeId: "01".repeat(16),
          challenge: "ab".repeat(32),
        });
      const body = JSON.parse(String(init?.body)) as Record<string, string>;
      expect(Object.keys(body).sort()).toEqual(
        [
          "challengeId",
          "identityPublicKey",
          "encryptionPublicKey",
          "keyBindingSignature",
          "devicePublicKey",
          "deviceLabel",
          "signature",
        ].sort(),
      );
      const devicePublicKey = Uint8Array.from(
        body.devicePublicKey.match(/../gu)!.map((v) => Number.parseInt(v, 16)),
      );
      const signature = Uint8Array.from(
        body.signature.match(/../gu)!.map((v) => Number.parseInt(v, 16)),
      );
      expect(
        verifyDeviceRegistration(
          keys.identity.publicKey,
          body.challengeId,
          "ab".repeat(32),
          devicePublicKey,
          signature,
        ),
      ).toBe(true);
      const deviceId = deviceIdFromPublicKey(devicePublicKey);
      expect(
        decryptDeviceLabel({
          historyKey: keys.historyKey,
          deviceId,
          blob: body.deviceLabel,
        }),
      ).toEqual({ browser: "unknown", os: "unknown" });
      return Response.json({
        token: "device-token",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
        deviceId,
      });
    };
    const result = await registerDevice(keys, fetcher);
    expect(result.session.deviceId).toBe(
      deviceIdFromPublicKey(result.deviceKeys.device.publicKey),
    );
  });

  it("rejects mismatched device registration response IDs", async () => {
    const fetcher: typeof fetch = async (input) => {
      if (String(input).endsWith("/auth/challenge"))
        return Response.json({
          challengeId: "01".repeat(16),
          challenge: "ab".repeat(32),
        });
      return Response.json({
        token: "device-token",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: "00".repeat(32),
        deviceId: "11".repeat(32),
      });
    };
    await expect(registerDevice(keys, fetcher)).rejects.toThrow(
      "unexpected registration data",
    );
  });

  it("keeps two consecutive login 401 responses retryable", async () => {
    const device = generateDeviceKeys();
    const deviceKeys = {
      identityPublicKey: keys.identity.publicKey,
      encryption: keys.encryption,
      historyKey: keys.historyKey,
      device,
    };
    let loginRequests = 0;
    const unauthorized: typeof fetch = async (input) => {
      if (String(input).endsWith("/auth/challenge"))
        return Response.json({
          challengeId: "01".repeat(16),
          challenge: "ab".repeat(32),
        });
      loginRequests++;
      return Response.json({ error: "invalid_credentials" }, { status: 401 });
    };
    await expect(deviceLogin(deviceKeys, unauthorized)).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
    });
    expect(loginRequests).toBe(2);
    const success: typeof fetch = async (input) =>
      String(input).endsWith("/auth/challenge")
        ? Response.json({
            challengeId: "01".repeat(16),
            challenge: "ab".repeat(32),
          })
        : Response.json({
            token: "device-token",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            userId: userIdFromPublicKey(keys.identity.publicKey),
            deviceId: deviceIdFromPublicKey(device.publicKey),
          });
    await expect(deviceLogin(deviceKeys, success)).resolves.toMatchObject({
      deviceId: deviceIdFromPublicKey(device.publicKey),
    });
  });

  it("requires the login 401 grace period and resets it after success", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    const device = generateDeviceKeys();
    const deviceKeys = {
      identityPublicKey: keys.identity.publicKey,
      encryption: keys.encryption,
      historyKey: keys.historyKey,
      device,
    };
    let challenge = 0;
    let login = 0;
    const retryFetcher: typeof fetch = async (input) => {
      if (String(input).endsWith("/auth/challenge")) {
        challenge++;
        return Response.json({
          challengeId: String(challenge).padStart(16, "0"),
          challenge: "cd".repeat(32),
        });
      }
      login++;
      if (login === 1)
        return Response.json({ error: "invalid_credentials" }, { status: 401 });
      const deviceId = deviceIdFromPublicKey(device.publicKey);
      return Response.json({
        token: "device-token",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId: userIdFromPublicKey(keys.identity.publicKey),
        deviceId,
      });
    };
    await expect(deviceLogin(deviceKeys, retryFetcher)).resolves.toMatchObject({
      deviceId: deviceIdFromPublicKey(device.publicKey),
    });
    expect(challenge).toBe(2);

    const revokedFetcher: typeof fetch = async (input) =>
      String(input).endsWith("/auth/challenge")
        ? Response.json({
            challengeId: "01".repeat(16),
            challenge: "ab".repeat(32),
          })
        : Response.json({ error: "device_revoked" }, { status: 403 });
    await expect(deviceLogin(deviceKeys, revokedFetcher)).rejects.toMatchObject(
      { name: "DeviceRevokedError", reason: "revoked_403" },
    );

    const twiceUnauthorized: typeof fetch = async (input) =>
      String(input).endsWith("/auth/challenge")
        ? Response.json({
            challengeId: "01".repeat(16),
            challenge: "ab".repeat(32),
          })
        : Response.json({ error: "invalid_credentials" }, { status: 401 });
    await expect(
      deviceLogin(deviceKeys, twiceUnauthorized),
    ).rejects.toMatchObject({ name: "ApiError", status: 401 });
    await expect(deviceLogin(deviceKeys, retryFetcher)).resolves.toBeDefined();
    await expect(
      deviceLogin(deviceKeys, twiceUnauthorized),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
    });
    now.mockReturnValue(10_000);
    await expect(
      deviceLogin(deviceKeys, twiceUnauthorized),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
    });
    await expect(
      deviceLogin(deviceKeys, twiceUnauthorized),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
    });

    now.mockReturnValue(121_000);
    await expect(
      deviceLogin(deviceKeys, twiceUnauthorized),
    ).rejects.toMatchObject({
      name: "DeviceRevokedError",
      reason: "login_401_x5",
    });

    await expect(deviceLogin(deviceKeys, retryFetcher)).resolves.toBeDefined();
    now.mockReturnValue(130_000);
    await expect(
      deviceLogin(deviceKeys, twiceUnauthorized),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
    });
    await expect(
      deviceLogin(deviceKeys, twiceUnauthorized),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
    });
    await expect(
      deviceLogin(deviceKeys, twiceUnauthorized),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
    });

    now.mockReturnValue(251_000);
    await expect(
      deviceLogin(deviceKeys, twiceUnauthorized),
    ).rejects.toMatchObject({
      name: "DeviceRevokedError",
      reason: "login_401_x5",
    });

    const limited: typeof fetch = async (input) =>
      String(input).endsWith("/auth/challenge")
        ? Response.json({
            challengeId: "01".repeat(16),
            challenge: "ab".repeat(32),
          })
        : Response.json({ error: "rate_limit" }, { status: 429 });
    await expect(deviceLogin(deviceKeys, limited)).rejects.toMatchObject({
      status: 429,
    });
  });
});

describe("device login error handling", () => {
  it("does not convert 500, network TypeError, or timeout into DeviceRevokedError", async () => {
    const device = generateDeviceKeys();
    const deviceKeys = {
      identityPublicKey: keys.identity.publicKey,
      encryption: keys.encryption,
      historyKey: keys.historyKey,
      device,
    };
    const challenge = async (input: string | URL | Request) =>
      String(input).endsWith("/auth/challenge")
        ? Response.json({
            challengeId: "01".repeat(16),
            challenge: "ab".repeat(32),
          })
        : undefined;

    const fetch500: typeof fetch = async (input) =>
      (await challenge(input)) ??
      Response.json({ error: "server" }, { status: 500 });
    await expect(deviceLogin(deviceKeys, fetch500)).rejects.toMatchObject({
      status: 500,
    });

    const fetchNetwork: typeof fetch = async (input) => {
      const result = await challenge(input);
      if (result) return result;
      throw new TypeError("network failed");
    };
    await expect(deviceLogin(deviceKeys, fetchNetwork)).rejects.toBeInstanceOf(
      TypeError,
    );

    vi.useFakeTimers();
    const fetchTimeout: typeof fetch = async (input, init) => {
      const result = await challenge(input);
      if (result) return result;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    };
    const timeoutPromise = deviceLogin(deviceKeys, fetchTimeout);
    const timeoutAssertion = expect(timeoutPromise).rejects.toMatchObject({
      status: 0,
      code: "network_timeout",
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await timeoutAssertion;
    vi.useRealTimers();
  });

  it("loginWithKeys uses the device login path", async () => {
    const paths: string[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      paths.push(url);
      if (url.endsWith("/auth/challenge"))
        return Response.json({
          challengeId: "01".repeat(16),
          challenge: "ab".repeat(32),
        });
      if (url.endsWith("/auth/device/login")) {
        const body = JSON.parse(String(init?.body)) as Record<string, string>;
        const deviceId = body.deviceId;
        return Response.json({
          token: "device",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          userId: userIdFromPublicKey(keys.identity.publicKey),
          deviceId,
        });
      }
      throw new Error("unexpected path");
    };

    const device = generateDeviceKeys();
    await loginWithKeys(
      {
        identityPublicKey: keys.identity.publicKey,
        encryption: keys.encryption,
        historyKey: keys.historyKey,
        device,
      },
      fetcher,
    );
    expect(paths.some((path) => path.endsWith("/auth/device/login"))).toBe(
      true,
    );

    expect(paths.map((path) => new URL(path).pathname)).toEqual([
      "/auth/challenge",
      "/auth/device/login",
    ]);
  });

  it("loginWithKeys throws DeviceRevokedError for legacy keys without any request", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(loginWithKeys(keys, fetcher)).rejects.toMatchObject({
      name: "DeviceRevokedError",
      reason: "legacy_keys",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("peer key verification", () => {
  it("refuses a key whose identity binding signature is invalid", () => {
    const peerId = bytesToHex(keys.identity.publicKey);
    const peerKeys = {
      userId: peerId,
      encryptionPublicKey: bytesToHex(keys.encryption.publicKey),
      keyBindingSignature: "00".repeat(64),
    };
    expect(() => verifyUserKeys(peerId, peerKeys)).toThrow(
      "key_binding_invalid",
    );
    expect(
      verifyUserKeys(peerId, {
        ...peerKeys,
        keyBindingSignature: bytesToHex(
          signKeyBinding(keys.identity.privateKey, keys.encryption.publicKey),
        ),
      }),
    ).toEqual(keys.encryption.publicKey);
  });
});

describe("API request timeout", () => {
  afterEach(() => vi.useRealTimers());
  it("aborts a request after ten seconds with network_timeout", async () => {
    vi.useFakeTimers();
    const fetcher: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    const pending = getUserKeys("0".repeat(64), "token", fetcher);
    const assertion = expect(pending).rejects.toMatchObject({
      status: 0,
      code: "network_timeout",
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
  });
});

describe("edit in place API", () => {
  it("sends the two ciphertexts as JSON to the row of the message", async () => {
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    await updateMessage(
      "row-id",
      "cipher-text",
      "sender-copy",
      "session-token",
      async (input, init) => {
        requestUrl = String(input);
        requestInit = init;
        return new Response(null, { status: 204 });
      },
    );
    expect(requestUrl).toBe("http://localhost:3000/messages/row-id");
    expect(requestInit?.method).toBe("PUT");
    expect(new Headers(requestInit?.headers).get("Content-Type")).toBe(
      "application/json",
    );
    expect(new Headers(requestInit?.headers).get("Authorization")).toBe(
      "Bearer session-token",
    );
    expect(JSON.parse(String(requestInit?.body))).toEqual({
      ciphertext: "cipher-text",
      senderCopy: "sender-copy",
    });
  });

  it("reads changed rows with the changedAfter cursor and a page of one hundred", async () => {
    let requestUrl = "";
    const page = await getHistoryChangedAfter(
      "ab".repeat(32),
      "session-token",
      "42",
      async (input) => {
        requestUrl = String(input);
        return Response.json({ messages: [], hasMore: false });
      },
    );
    expect(requestUrl).toBe(
      `http://localhost:3000/history/${"ab".repeat(32)}?limit=100&changedAfter=42`,
    );
    expect(page).toEqual({ messages: [], hasMore: false });
  });
});

describe("delete own message API", () => {
  it("sends a bare DELETE to the server row without a body or Content-Type", async () => {
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    const result = await deleteMessage(
      "row-id",
      "session-token",
      async (input, init) => {
        requestUrl = String(input);
        requestInit = init;
        return new Response(null, { status: 204 });
      },
    );
    expect(requestUrl).toBe("http://localhost:3000/messages/row-id");
    expect(requestInit?.method).toBe("DELETE");
    const headers = new Headers(requestInit?.headers);
    expect(headers.get("Content-Type")).toBeNull();
    expect(headers.get("Authorization")).toBe("Bearer session-token");
    expect(requestInit?.body).toBeUndefined();
    expect(result).toBeUndefined();
  });
});

describe("hide incoming messages API", () => {
  it("posts the ids as JSON and reads the answer shape", async () => {
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    const result = await hideMessageRows(
      ["row-1", "row-2"],
      "session-token",
      async (input, init) => {
        requestUrl = String(input);
        requestInit = init;
        return Response.json({ hidden: 2, changeSeq: "42" });
      },
    );
    expect(requestUrl).toBe("http://localhost:3000/messages/hide");
    expect(requestInit?.method).toBe("POST");
    const headers = new Headers(requestInit?.headers);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Authorization")).toBe("Bearer session-token");
    expect(JSON.parse(String(requestInit?.body))).toEqual({
      ids: ["row-1", "row-2"],
    });
    expect(result).toEqual({ hidden: 2, changeSeq: "42" });
  });

  it("accepts a null changeSeq when the server changed nothing", async () => {
    const result = await hideMessageRows(["row-1"], "token", async () =>
      Response.json({ hidden: 0, changeSeq: null }),
    );
    expect(result).toEqual({ hidden: 0, changeSeq: null });
  });

  it("rejects a malformed answer as a server failure", async () => {
    for (const body of [
      null,
      {},
      { hidden: 1 },
      { hidden: "1", changeSeq: "2" },
      { hidden: 1, changeSeq: "abc" },
      { hidden: -1, changeSeq: null },
      { hidden: 1.5, changeSeq: null },
    ])
      await expect(
        hideMessageRows(["row-1"], "token", async () => Response.json(body)),
      ).rejects.toMatchObject({ status: 502, code: "invalid_response" });
  });

  it("keeps the server status and code on an error answer", async () => {
    await expect(
      hideMessageRows(["row-1"], "token", async () =>
        Response.json({ error: "invalid_request" }, { status: 400 }),
      ),
    ).rejects.toMatchObject({ status: 400, code: "invalid_request" });
    await expect(
      hideMessageRows(["row-1"], "token", async () =>
        Response.json({ error: "rate_limited" }, { status: 429 }),
      ),
    ).rejects.toMatchObject({ status: 429, code: "rate_limited" });
  });
});

describe("devices API", () => {
  it("gets and revokes devices with bearer authentication", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      if (String(input).endsWith("/devices/revoke-others"))
        return Response.json({ revoked: 2, endedLegacySessions: 1 });
      if (String(input).includes("/devices/device-a"))
        return new Response(null, { status: 204 });
      return Response.json({ devices: [] });
    };
    await getDevices("session-token", fetcher);
    await revokeDevice("device-a", "session-token", fetcher);
    await revokeOtherDevices("session-token", fetcher);
    expect(calls[0]?.url).toBe("http://localhost:3000/devices");
    expect(calls[0]?.init?.method).toBeUndefined();
    expect(new Headers(calls[0]?.init?.headers).get("Authorization")).toBe(
      "Bearer session-token",
    );
    expect(calls[1]?.url).toBe("http://localhost:3000/devices/device-a");
    expect(calls[1]?.init?.method).toBe("DELETE");
    expect(calls[2]?.init?.method).toBe("POST");
  });

  it("returns ApiError for 404 and 409 revoke responses", async () => {
    await expect(
      revokeDevice("missing", "token", async () =>
        Response.json({ error: "not_found" }, { status: 404 }),
      ),
    ).rejects.toBeInstanceOf(ApiError);
    await expect(
      revokeDevice("self", "token", async () =>
        Response.json({ error: "current_device" }, { status: 409 }),
      ),
    ).rejects.toMatchObject({ status: 409, code: "current_device" });
  });
});

describe("delete conversation API", () => {
  it("sends an authenticated DELETE and returns the server clear boundary", async () => {
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    const result = await deleteConversation(
      "ab".repeat(32),
      "session-token",
      async (input, init) => {
        requestUrl = String(input);
        requestInit = init;
        return Response.json({ clearedBeforeSeq: "100" });
      },
    );
    expect(requestUrl).toBe(
      `http://localhost:3000/conversations/${"ab".repeat(32)}`,
    );
    expect(requestInit?.method).toBe("DELETE");
    expect(new Headers(requestInit?.headers).get("Authorization")).toBe(
      "Bearer session-token",
    );
    expect(result).toEqual({ clearedBeforeSeq: "100" });
  });

  it("sends an authenticated JSON POST to erase the conversation", async () => {
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    const result = await eraseConversation(
      "ab".repeat(32),
      "session-token",
      async (input, init) => {
        requestUrl = String(input);
        requestInit = init;
        return Response.json({ erased: 3, clearedBeforeSeq: "100" });
      },
    );
    expect(requestUrl).toBe(
      `http://localhost:3000/conversations/${"ab".repeat(32)}/erase`,
    );
    expect(requestInit?.method).toBe("POST");
    const headers = new Headers(requestInit?.headers);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Authorization")).toBe("Bearer session-token");
    expect(requestInit?.body).toBe("{}");
    expect(result).toEqual({ erased: 3, clearedBeforeSeq: "100" });
  });
});

describe("push subscription API", () => {
  it("requests the push config with the session token", async () => {
    let captured: { url: string; init?: RequestInit } | undefined;
    await getPushConfig("session-token", async (input, init) => {
      captured = { url: String(input), init };
      return Response.json({ enabled: false });
    });
    expect(captured?.url.endsWith("/push/config")).toBe(true);
    expect(captured?.init?.method ?? "GET").toBe("GET");
    expect(new Headers(captured?.init?.headers).get("Authorization")).toBe(
      "Bearer session-token",
    );
  });
  it("sends the push subscription body with PUT", async () => {
    let captured: { url: string; init?: RequestInit } | undefined;
    const body = {
      endpoint: "https://push.example/endpoint",
      keys: { p256dh: "public", auth: "secret" },
      lang: "uk" as const,
    };
    await putPushSubscription("session-token", body, async (input, init) => {
      captured = { url: String(input), init };
      return new Response(null, { status: 204 });
    });
    expect(captured?.url.endsWith("/push/subscription")).toBe(true);
    expect(captured?.init?.method).toBe("PUT");
    expect(new Headers(captured?.init?.headers).get("Authorization")).toBe(
      "Bearer session-token",
    );
    expect(new Headers(captured?.init?.headers).get("Content-Type")).toBe(
      "application/json",
    );
    expect(JSON.parse(String(captured?.init?.body))).toEqual(body);
  });
  it("removes the push subscription with DELETE", async () => {
    let captured: { url: string; init?: RequestInit } | undefined;
    await deletePushSubscription("session-token", async (input, init) => {
      captured = { url: String(input), init };
      return new Response(null, { status: 204 });
    });
    expect(captured?.url.endsWith("/push/subscription")).toBe(true);
    expect(captured?.init?.method).toBe("DELETE");
    expect(new Headers(captured?.init?.headers).get("Authorization")).toBe(
      "Bearer session-token",
    );
  });
});
