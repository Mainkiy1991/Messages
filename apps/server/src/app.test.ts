import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import pg from "pg";
import WebSocket from "ws";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  bytesToHex,
  deviceIdFromPublicKey,
  decryptHistoryEntry,
  decryptTextMessage,
  decryptDeviceLabel,
  deriveKeys,
  encryptDeviceLabel,
  encryptHistoryEntry,
  encryptTextMessage,
  generateDeviceKeys,
  signDeviceAuth,
  signDeviceRegistration,
  signAuth,
  signKeyBinding,
  generateMnemonic,
  newReplayMessageId,
} from "@messages/crypto";
import { buildApp } from "./app.js";
import { getWebSocketMemoryState } from "./ws.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl && process.env.CI === "true") {
  throw new Error(
    "TEST_DATABASE_URL is required in CI; server tests cannot be skipped.",
  );
}
if (!databaseUrl) {
  console.warn(
    "Skipping server integration tests: TEST_DATABASE_URL is not set (CI requires PostgreSQL 16).",
  );
}
const { Pool } = pg;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : null;
const suite = databaseUrl ? describe : describe.skip;
const testSockets = new Set<WebSocket>();
const serverSockets = new Set<Socket>();
const phrase =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const keys = deriveKeys(phrase);
const identityPublicKey = bytesToHex(keys.identity.publicKey);
const encryptionPublicKey = bytesToHex(keys.encryption.publicKey);

suite("server authentication (PostgreSQL)", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let clock = Date.now();
  let accountIp = 1;

  beforeAll(async () => {
    await pool!.query(
      "DROP TABLE IF EXISTS conversation_clears, presence, read_markers, profile_shares, profiles, contact_books, messages, push_subscriptions, devices, sessions, users, schema_migrations CASCADE",
    );
    await pool!.query("DROP SEQUENCE IF EXISTS messages_change_seq");
    await pool!.query(
      await readFile(
        join(import.meta.dirname, "..", "migrations", "001_initial.sql"),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(import.meta.dirname, "..", "migrations", "002_messages.sql"),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(
          import.meta.dirname,
          "..",
          "migrations",
          "003_message_sequence.sql",
        ),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(
          import.meta.dirname,
          "..",
          "migrations",
          "004_history_contacts.sql",
        ),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(import.meta.dirname, "..", "migrations", "005_read_markers.sql"),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(import.meta.dirname, "..", "migrations", "006_presence.sql"),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(
          import.meta.dirname,
          "..",
          "migrations",
          "007_conversation_clears.sql",
        ),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(
          import.meta.dirname,
          "..",
          "migrations",
          "008_message_changes.sql",
        ),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(
          import.meta.dirname,
          "..",
          "migrations",
          "009_conversation_clears_hidden.sql",
        ),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(import.meta.dirname, "..", "migrations", "010_devices.sql"),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(import.meta.dirname, "..", "migrations", "013_profiles.sql"),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(
          import.meta.dirname,
          "..",
          "migrations",
          "014_push_subscriptions.sql",
        ),
        "utf8",
      ),
    );
    await pool!.query(
      await readFile(
        join(
          import.meta.dirname,
          "..",
          "migrations",
          "015_recipient_deleted.sql",
        ),
        "utf8",
      ),
    );
    app = await buildApp({
      databaseUrl: databaseUrl!,
      now: () => clock,
      trustProxy: true,
    });
    app.server.on("connection", (socket: Socket) => {
      serverSockets.add(socket);
      socket.once("close", () => serverSockets.delete(socket));
    });
  });

  afterAll(async () => {
    for (const socket of testSockets) socket.terminate();
    for (const socket of serverSockets) socket.destroy();
    await app?.close();
    await pool?.end();
  });

  async function createChallenge(target = app, forwardedFor?: string) {
    const requestIp =
      forwardedFor ??
      (() => {
        const index = accountIp++;
        return `198.18.${Math.floor(index / 250)}.${(index % 250) + 1}`;
      })();
    const response = await target.inject({
      method: "POST",
      url: "/auth/challenge",
      headers: { "x-forwarded-for": requestIp },
      payload: {},
    });
    return {
      ...(response.json() as { challengeId: string; challenge: string }),
      forwardedFor: requestIp,
    };
  }

  async function createAccount() {
    const accountKeys = deriveKeys(generateMnemonic(12));
    const accountId = bytesToHex(accountKeys.identity.publicKey);
    const registered = await registerDevice(accountKeys);
    expect(registered.response.statusCode).toBe(200);
    return {
      userId: accountId,
      token: registered.response.json().token as string,
      keys: accountKeys,
      device: registered.device,
      deviceId: registered.deviceId,
      response: registered.response,
    };
  }

  async function insertDevicelessSession(userId: string) {
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await pool!.query(
      "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)",
      [tokenHash, userId, new Date(clock + 30 * 24 * 60 * 60 * 1000)],
    );
    return token;
  }

  function deviceRegistrationPayload(
    accountKeys: typeof keys,
    challenge: { challengeId: string; challenge: string },
    device: ReturnType<typeof generateDeviceKeys>,
    overrides: Record<string, unknown> = {},
  ) {
    const deviceId = deviceIdFromPublicKey(device.publicKey);
    return {
      challengeId: challenge.challengeId,
      identityPublicKey: bytesToHex(accountKeys.identity.publicKey),
      encryptionPublicKey: bytesToHex(accountKeys.encryption.publicKey),
      keyBindingSignature: bytesToHex(
        signKeyBinding(
          accountKeys.identity.privateKey,
          accountKeys.encryption.publicKey,
        ),
      ),
      devicePublicKey: bytesToHex(device.publicKey),
      deviceLabel: encryptDeviceLabel({
        historyKey: accountKeys.historyKey,
        deviceId,
        browser: "Test Browser",
        os: "Test OS",
      }),
      signature: bytesToHex(
        signDeviceRegistration(
          accountKeys.identity.privateKey,
          challenge.challengeId,
          challenge.challenge,
          device.publicKey,
        ),
      ),
      ...overrides,
    };
  }

  async function registerDevice(
    accountKeys = keys,
    label = { browser: "Test Browser", os: "Test OS" },
  ) {
    const challenge = await createChallenge();
    const device = generateDeviceKeys();
    const deviceId = deviceIdFromPublicKey(device.publicKey);
    const deviceLabel = encryptDeviceLabel({
      historyKey: accountKeys.historyKey,
      deviceId,
      ...label,
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/device/register",
      headers: { "x-forwarded-for": challenge.forwardedFor },
      payload: deviceRegistrationPayload(accountKeys, challenge, device, {
        deviceLabel,
      }),
    });
    return { challenge, device, deviceId, deviceLabel, response };
  }

  async function loginDevice(device: {
    privateKey: Uint8Array;
    publicKey: Uint8Array;
  }) {
    const challenge = await createChallenge();
    const deviceId = deviceIdFromPublicKey(device.publicKey);
    const response = await app.inject({
      method: "POST",
      url: "/auth/device/login",
      headers: { "x-forwarded-for": challenge.forwardedFor },
      payload: {
        challengeId: challenge.challengeId,
        deviceId,
        signature: bytesToHex(
          signDeviceAuth(
            device.privateKey,
            challenge.challengeId,
            challenge.challenge,
          ),
        ),
      },
    });
    return { challenge, deviceId, response };
  }

  async function listen() {
    if (!app.server.listening) await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (!address || typeof address === "string")
      throw new Error("Expected TCP address");
    return `ws://127.0.0.1:${address.port}/ws`;
  }

  let websocketIp = 1;

  function connect(
    url: string,
    options: { origin?: string; forwardedFor?: string } = {},
  ) {
    const forwardedFor = options.forwardedFor ?? `192.0.2.${websocketIp++}`;
    const socket = new WebSocket(url, {
      headers: {
        origin: options.origin ?? "http://localhost:5173",
        "x-forwarded-for": forwardedFor,
      },
    });
    testSockets.add(socket);
    socket.once("close", () => testSockets.delete(socket));
    frameBuffers.set(socket, []);
    socket.on("message", (data) => {
      try {
        const frame = JSON.parse(data.toString()) as Record<string, unknown>;
        const waiters = frameWaiters.get(socket) ?? [];
        const index = waiters.findIndex((waiter) => waiter.predicate(frame));
        if (index >= 0) {
          const [waiter] = waiters.splice(index, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(frame);
        } else {
          frameBuffers.get(socket)?.push(frame);
        }
      } catch {
        // Invalid JSON is tested through a direct frame listener.
      }
    });
    return socket;
  }

  const frameBuffers = new WeakMap<WebSocket, Record<string, unknown>[]>();
  const frameWaiters = new WeakMap<
    WebSocket,
    Array<{
      predicate: (frame: Record<string, unknown>) => boolean;
      resolve: (frame: Record<string, unknown>) => void;
      timer: ReturnType<typeof setTimeout>;
    }>
  >();

  function nextFrame(
    socket: WebSocket,
    predicate: (frame: Record<string, unknown>) => boolean,
  ) {
    const buffered = frameBuffers.get(socket) ?? [];
    const bufferedIndex = buffered.findIndex(predicate);
    if (bufferedIndex >= 0) {
      return Promise.resolve(buffered.splice(bufferedIndex, 1)[0]);
    }
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        const waiters = frameWaiters.get(socket) ?? [];
        const index = waiters.findIndex((waiter) => waiter.resolve === resolve);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error("Timed out waiting for WebSocket frame"));
      }, 5000);
      const waiters = frameWaiters.get(socket) ?? [];
      waiters.push({ predicate, resolve, timer });
      frameWaiters.set(socket, waiters);
    });
  }

  async function connectAuth(
    token: string,
    url: string,
    extraAuth: Record<string, unknown> = {},
  ) {
    const socket = connect(url, { origin: "http://localhost:5173" });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const authFrame = nextFrame(socket, (frame) => frame.type === "auth_ok");
    socket.send(JSON.stringify({ type: "auth", token, ...extraAuth }));
    return { socket, auth: await authFrame };
  }

  async function waitForDeviceLastSeenAfter(deviceId: string, after: Date) {
    const deadline = Date.now() + 1_000;
    while (Date.now() < deadline) {
      const result = await pool!.query<{ last_seen_at: Date }>(
        "SELECT last_seen_at FROM devices WHERE device_id=$1",
        [deviceId],
      );
      if (result.rows[0]!.last_seen_at.getTime() > after.getTime()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Device last_seen_at was not updated");
  }

  function sendFrame(socket: WebSocket, frame: Record<string, unknown>) {
    socket.send(JSON.stringify(frame));
  }

  function payload(to: string, clientMsgId = randomId()) {
    return {
      type: "send",
      clientMsgId,
      to,
      ciphertext: Buffer.from("cipher").toString("base64"),
      senderCopy: Buffer.from("copy").toString("base64"),
    };
  }

  function randomId() {
    return randomBytes(16).toString("hex");
  }

  it("old login endpoint answers 410 login_removed", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { malformed: true },
    });
    expect(response.statusCode).toBe(410);
    expect(response.json()).toEqual({ error: "login_removed" });
  });

  it("rejects expired device registration challenges", async () => {
    const challenge = await createChallenge();
    const device = generateDeviceKeys();
    const payload = deviceRegistrationPayload(keys, challenge, device);
    clock += 61_000;
    const response = await app.inject({
      method: "POST",
      url: "/auth/device/register",
      headers: { "x-forwarded-for": challenge.forwardedFor },
      payload,
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "invalid_credentials" });
  });

  it("rejects device registrations signed by a different identity key", async () => {
    const challenge = await createChallenge();
    const device = generateDeviceKeys();
    const foreignKeys = deriveKeys(
      "legal winner thank year wave sausage worth useful legal winner thank yellow",
    );
    const payload = deviceRegistrationPayload(keys, challenge, device, {
      signature: bytesToHex(
        signDeviceRegistration(
          foreignKeys.identity.privateKey,
          challenge.challengeId,
          challenge.challenge,
          device.publicKey,
        ),
      ),
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/device/register",
      headers: { "x-forwarded-for": challenge.forwardedFor },
      payload,
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "invalid_credentials" });
  });

  it("rejects encryption key substitution without a valid device binding", async () => {
    const challenge = await createChallenge();
    const device = generateDeviceKeys();
    const response = await app.inject({
      method: "POST",
      url: "/auth/device/register",
      headers: { "x-forwarded-for": challenge.forwardedFor },
      payload: deviceRegistrationPayload(keys, challenge, device, {
        encryptionPublicKey: "00".repeat(32),
      }),
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "invalid_credentials" });
  });

  it("returns 401 from /me without a token", async () => {
    expect((await app.inject({ method: "GET", url: "/me" })).statusCode).toBe(
      401,
    );
  });

  it("returns 401 from /me with an invalid token", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: "Bearer invalid" },
    });
    expect(response.statusCode).toBe(401);
  });

  it("returns found and missing public keys", async () => {
    const token = (await registerDevice()).response.json().token;
    const found = await app.inject({
      method: "GET",
      url: `/users/${identityPublicKey}/keys`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(found.statusCode).toBe(200);
    expect(found.json().userId).toBe(identityPublicKey);
    const missing = await app.inject({
      method: "GET",
      url: `/users/${"00".repeat(32)}/keys`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("invalidates a session after logout", async () => {
    const token = (await registerDevice()).response.json().token;
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/auth/logout",
          headers: { authorization: `Bearer ${token}` },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/me",
          headers: { authorization: `Bearer ${token}` },
        })
      ).statusCode,
    ).toBe(401);
  });

  it("returns 401 for /me?x=1 without a token", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/me?x=1" })).statusCode,
    ).toBe(401);
  });

  it("ignores X-Auth-User-Id without a token, including query URLs", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/me?x=1",
      headers: { "x-auth-user-id": identityPublicKey },
    });
    expect(response.statusCode).toBe(401);
  });

  it("uses the token identity and ignores X-Auth-User-Id", async () => {
    const token = (await registerDevice()).response.json().token;
    const me = await app.inject({
      method: "GET",
      url: "/me?x=1",
      headers: {
        authorization: `Bearer ${token}`,
        "x-auth-user-id": "00".repeat(32),
      },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().userId).toBe(identityPublicKey);
  });

  it("accepts a valid first-frame WebSocket authentication", async () => {
    const account = await createAccount();
    const { socket, auth } = await connectAuth(account.token, await listen());
    expect(auth).toEqual({ type: "auth_ok", userId: account.userId });
    socket.close();
  });

  it("rejects a deviceless session during WebSocket authentication", async () => {
    const account = await createAccount();
    const token = await insertDevicelessSession(account.userId);
    const socket = connect(await listen());
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const closed = new Promise<number>((resolve) =>
      socket.once("close", (code) => resolve(code)),
    );
    socket.send(JSON.stringify({ type: "auth", token }));
    expect(await closed).toBe(4401);
  });

  it("rejects a deviceless session on authenticated HTTP routes", async () => {
    const account = await createAccount();
    const token = await insertDevicelessSession(account.userId);
    const response = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
  });

  it("closes only the revoked device WebSocket", async () => {
    const account = await createAccount();
    const deviceA = await registerDevice(account.keys);
    const deviceB = await registerDevice(account.keys);
    const url = await listen();
    const socketA = (await connectAuth(deviceA.response.json().token, url))
      .socket;
    const socketB = (await connectAuth(deviceB.response.json().token, url))
      .socket;
    const closedA = new Promise<number>((resolve) =>
      socketA.once("close", (code) => resolve(code)),
    );

    const deleted = await app.inject({
      method: "DELETE",
      url: `/devices/${deviceA.deviceId}`,
      headers: { authorization: `Bearer ${deviceB.response.json().token}` },
    });
    expect(deleted.statusCode).toBe(204);
    expect(await closedA).toBe(4401);
    expect(socketB.readyState).toBe(WebSocket.OPEN);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/me",
          headers: { authorization: `Bearer ${deviceB.response.json().token}` },
        })
      ).statusCode,
    ).toBe(200);
    const closedB = new Promise<void>((resolve) =>
      socketB.once("close", () => resolve()),
    );
    socketB.close();
    await closedB;
  });

  it("sends session_ended before closing a revoked device WebSocket", async () => {
    const account = await createAccount();
    const deviceA = await registerDevice(account.keys);
    const deviceB = await registerDevice(account.keys);
    const url = await listen();
    const socket = (await connectAuth(deviceA.response.json().token, url))
      .socket;
    const events: string[] = [];
    socket.on("message", (data) =>
      events.push(JSON.parse(data.toString()).type),
    );
    socket.on("close", (code) => events.push(`close:${code}`));
    const closed = new Promise<void>((resolve) =>
      socket.once("close", resolve),
    );
    const deleted = await app.inject({
      method: "DELETE",
      url: `/devices/${deviceA.deviceId}`,
      headers: { authorization: `Bearer ${deviceB.response.json().token}` },
    });
    expect(deleted.statusCode).toBe(204);
    await closed;
    expect(events).toEqual(["session_ended", "close:4401"]);
    const other = (await connectAuth(deviceB.response.json().token, url))
      .socket;
    other.close();
  });

  it("sends session_ended before closing other device sockets", async () => {
    const accountKeys = deriveKeys(generateMnemonic(12));
    const deviceA = await registerDevice(accountKeys);
    const deviceB = await registerDevice(accountKeys);
    const socket = (
      await connectAuth(deviceA.response.json().token, await listen())
    ).socket;
    const events: string[] = [];
    socket.on("message", (data) =>
      events.push(JSON.parse(data.toString()).type),
    );
    socket.on("close", (code) => events.push(`close:${code}`));
    const closed = new Promise<void>((resolve) =>
      socket.once("close", resolve),
    );
    const response = await app.inject({
      method: "POST",
      url: "/devices/revoke-others",
      headers: { authorization: `Bearer ${deviceB.response.json().token}` },
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    await closed;
    expect(events).toEqual(["session_ended", "close:4401"]);
    const current = (
      await connectAuth(deviceB.response.json().token, await listen())
    ).socket;
    current.close();
  });

  it("closes other device WebSockets on revoke-others and preserves the current one", async () => {
    const accountKeys = deriveKeys(generateMnemonic(12));
    const deviceA = await registerDevice(accountKeys);
    const deviceB = await registerDevice(accountKeys);
    const deviceC = await registerDevice(accountKeys);
    const url = await listen();
    const socketA = (await connectAuth(deviceA.response.json().token, url))
      .socket;
    const socketB = (await connectAuth(deviceB.response.json().token, url))
      .socket;
    const socketC = (await connectAuth(deviceC.response.json().token, url))
      .socket;
    const closedA = new Promise<number>((resolve) =>
      socketA.once("close", (code) => resolve(code)),
    );
    const closedB = new Promise<number>((resolve) =>
      socketB.once("close", (code) => resolve(code)),
    );

    const revoked = await app.inject({
      method: "POST",
      url: "/devices/revoke-others",
      headers: { authorization: `Bearer ${deviceC.response.json().token}` },
      payload: {},
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toMatchObject({
      revoked: 2,
    });
    expect(await closedA).toBe(4401);
    expect(await closedB).toBe(4401);
    expect(socketC.readyState).toBe(WebSocket.OPEN);
    const closedC = new Promise<void>((resolve) =>
      socketC.once("close", () => resolve()),
    );
    socketC.close();
    await closedC;
  });

  it("updates device last_seen_at on WebSocket authentication and close", async () => {
    const device = await registerDevice();
    const old = new Date("2000-01-01T00:00:00.000Z");
    await pool!.query("UPDATE devices SET last_seen_at=$2 WHERE device_id=$1", [
      device.deviceId,
      old,
    ]);

    const { socket } = await connectAuth(
      device.response.json().token,
      await listen(),
    );
    await waitForDeviceLastSeenAfter(device.deviceId, old);

    await pool!.query("UPDATE devices SET last_seen_at=$2 WHERE device_id=$1", [
      device.deviceId,
      old,
    ]);
    const closed = new Promise<void>((resolve) =>
      socket.once("close", () => resolve()),
    );
    socket.close();
    await closed;
    await waitForDeviceLastSeenAfter(device.deviceId, old);
  });

  it("applies migration 007 on a clean schema and after 006 without losing rows", async () => {
    const migrationFiles = [
      "001_initial.sql",
      "002_messages.sql",
      "003_message_sequence.sql",
      "004_history_contacts.sql",
      "005_read_markers.sql",
      "006_presence.sql",
      "007_conversation_clears.sql",
    ];
    async function applyInSchema(schema: string, count: number) {
      const client = await pool!.connect();
      try {
        await client.query(`CREATE SCHEMA ${schema}`);
        await client.query(`SET search_path TO ${schema}`);
        for (const name of migrationFiles.slice(0, count)) {
          const sql = await readFile(
            join(import.meta.dirname, "..", "migrations", name),
            "utf8",
          );
          await client.query(sql);
        }
        const columns = await client.query<{
          column_name: string;
          is_nullable: string;
        }>(
          `SELECT column_name, is_nullable FROM information_schema.columns
           WHERE table_schema=$1 AND table_name='presence' ORDER BY ordinal_position`,
          [schema],
        );
        expect(columns.rows).toEqual([
          { column_name: "user_id", is_nullable: "NO" },
          { column_name: "last_seen_at", is_nullable: "NO" },
        ]);
        const clearColumns = await client.query<{
          column_name: string;
          is_nullable: string;
          column_default: string | null;
        }>(
          `SELECT column_name, is_nullable, column_default
           FROM information_schema.columns
           WHERE table_schema=$1 AND table_name='conversation_clears'
           ORDER BY ordinal_position`,
          [schema],
        );
        expect(clearColumns.rows).toHaveLength(4);
        expect(clearColumns.rows.map((row) => row.column_name)).toEqual([
          "user_id",
          "peer_id",
          "cleared_before_seq",
          "updated_at",
        ]);
        expect(clearColumns.rows.map((row) => row.is_nullable)).toEqual([
          "NO",
          "NO",
          "NO",
          "NO",
        ]);
        expect(clearColumns.rows[3]?.column_default).toContain("now()");
      } finally {
        await client.query("SET search_path TO public");
        await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        client.release();
      }
    }

    await applyInSchema(`presence_clean_${randomBytes(5).toString("hex")}`, 7);

    const schema = `presence_upgrade_${randomBytes(5).toString("hex")}`;
    const client = await pool!.connect();
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET search_path TO ${schema}`);
      for (const name of migrationFiles.slice(0, 5)) {
        await client.query(
          await readFile(
            join(import.meta.dirname, "..", "migrations", name),
            "utf8",
          ),
        );
      }
      await client.query(
        `INSERT INTO users(id,encryption_public_key,key_binding_signature)
         VALUES($1,$1,$1)`,
        ["ab".repeat(32)],
      );
      await client.query(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$1,$2,'YQ==','YQ==')`,
        ["ab".repeat(32), randomId()],
      );
      await client.query(
        await readFile(
          join(import.meta.dirname, "..", "migrations", "006_presence.sql"),
          "utf8",
        ),
      );
      await client.query(
        await readFile(
          join(
            import.meta.dirname,
            "..",
            "migrations",
            "007_conversation_clears.sql",
          ),
          "utf8",
        ),
      );
      expect(
        (await client.query("SELECT count(*)::int AS count FROM messages"))
          .rows[0]?.count,
      ).toBe(1);
      expect(
        (await client.query("SELECT count(*)::int AS count FROM presence"))
          .rows[0]?.count,
      ).toBe(0);
      expect(
        (
          await client.query(
            "SELECT count(*)::int AS count FROM conversation_clears",
          )
        ).rows[0]?.count,
      ).toBe(0);
    } finally {
      await client.query("SET search_path TO public");
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      client.release();
    }
  });

  it("marks legacy conversation clears hidden in migration 009", async () => {
    const schema = `hidden_upgrade_${randomBytes(5).toString("hex")}`;
    const client = await pool!.connect();
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET search_path TO ${schema}`);
      for (const name of [
        "001_initial.sql",
        "002_messages.sql",
        "003_message_sequence.sql",
        "004_history_contacts.sql",
        "005_read_markers.sql",
        "006_presence.sql",
        "007_conversation_clears.sql",
        "008_message_changes.sql",
      ]) {
        await client.query(
          await readFile(
            join(import.meta.dirname, "..", "migrations", name),
            "utf8",
          ),
        );
      }
      const userId = randomBytes(32).toString("hex");
      await client.query(
        `INSERT INTO users(id,encryption_public_key,key_binding_signature)
         VALUES($1,$1,$1)`,
        [userId],
      );
      await client.query(
        `INSERT INTO conversation_clears(user_id,peer_id,cleared_before_seq)
         VALUES($1,$2,123)`,
        [userId, randomBytes(32).toString("hex")],
      );
      await client.query(
        await readFile(
          join(
            import.meta.dirname,
            "..",
            "migrations",
            "009_conversation_clears_hidden.sql",
          ),
          "utf8",
        ),
      );

      const migrated = await client.query<{ hidden: boolean }>(
        "SELECT hidden FROM conversation_clears WHERE user_id=$1",
        [userId],
      );
      const defaultValue = await client.query<{ column_default: string }>(
        `SELECT column_default FROM information_schema.columns
         WHERE table_schema=$1 AND table_name='conversation_clears' AND column_name='hidden'`,
        [schema],
      );
      expect(migrated.rows[0]!.hidden).toBe(true);
      expect(defaultValue.rows[0]!.column_default).toContain("false");
    } finally {
      await client.query("SET search_path TO public");
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      client.release();
    }
  });

  it("adds device sessions in migration 010 without invalidating legacy sessions", async () => {
    const schema = `devices_upgrade_${randomBytes(5).toString("hex")}`;
    const client = await pool!.connect();
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET search_path TO ${schema}`);
      for (const name of [
        "001_initial.sql",
        "002_messages.sql",
        "003_message_sequence.sql",
        "004_history_contacts.sql",
        "005_read_markers.sql",
        "006_presence.sql",
        "007_conversation_clears.sql",
        "008_message_changes.sql",
        "009_conversation_clears_hidden.sql",
      ]) {
        await client.query(
          await readFile(
            join(import.meta.dirname, "..", "migrations", name),
            "utf8",
          ),
        );
      }

      const userId = randomBytes(32).toString("hex");
      const legacyTokenHash = randomBytes(32).toString("hex");
      await client.query(
        `INSERT INTO users(id,encryption_public_key,key_binding_signature)
         VALUES($1,$1,$1)`,
        [userId],
      );
      await client.query(
        "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
        [legacyTokenHash, userId],
      );
      await client.query(
        await readFile(
          join(import.meta.dirname, "..", "migrations", "010_devices.sql"),
          "utf8",
        ),
      );

      const legacy = await client.query<{ device_id: string | null }>(
        "SELECT device_id FROM sessions WHERE token_hash=$1",
        [legacyTokenHash],
      );
      expect(legacy.rows).toEqual([{ device_id: null }]);

      const deviceId = randomBytes(32).toString("hex");
      const deviceTokenHash = randomBytes(32).toString("hex");
      await client.query(
        "INSERT INTO devices(device_id,user_id,label_ciphertext) VALUES($1,$2,'YQ==')",
        [deviceId, userId],
      );
      await client.query(
        "INSERT INTO sessions(token_hash,user_id,device_id,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",
        [deviceTokenHash, userId, deviceId],
      );
      await client.query("DELETE FROM devices WHERE device_id=$1", [deviceId]);
      const cascaded = await client.query(
        "SELECT 1 FROM sessions WHERE token_hash=$1",
        [deviceTokenHash],
      );
      expect(cascaded.rowCount).toBe(0);
    } finally {
      await client.query("SET search_path TO public");
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      client.release();
    }
  });

  it("tracks presence across multiple authenticated sockets and persists last seen", async () => {
    const a = await createAccount();
    const b = await createAccount();
    await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'YQ==','YQ=='),($2,$1,$4,'Yg==','Yg==')`,
      [a.userId, b.userId, randomId(), randomId()],
    );
    await app.inject({
      method: "DELETE",
      url: `/conversations/${b.userId}`,
      headers: { authorization: `Bearer ${a.token}` },
    });
    const url = await listen();
    const viewer = (await connectAuth(a.token, url)).socket;
    const initial = nextFrame(viewer, (frame) => frame.type === "presence");
    sendFrame(viewer, { type: "presence_subscribe", peerIds: [b.userId] });
    expect((await initial).presences).toEqual([
      { peerId: b.userId, online: false, lastSeenAt: null },
    ]);

    const online = nextFrame(
      viewer,
      (frame) =>
        frame.type === "presence" &&
        Array.isArray(frame.presences) &&
        (frame.presences[0] as { online?: boolean } | undefined)?.online ===
          true,
    );
    const b1 = (await connectAuth(b.token, url)).socket;
    expect((await online).presences).toEqual([
      { peerId: b.userId, online: true, lastSeenAt: null },
    ]);
    const b2 = (await connectAuth(b.token, url)).socket;

    const b1Closed = new Promise<void>((resolve) =>
      b1.once("close", () => resolve()),
    );
    b1.close();
    await b1Closed;
    const stillOnline = nextFrame(viewer, (frame) => frame.type === "presence");
    sendFrame(viewer, { type: "presence_subscribe", peerIds: [b.userId] });
    expect((await stillOnline).presences).toEqual([
      { peerId: b.userId, online: true, lastSeenAt: null },
    ]);

    const offline = nextFrame(
      viewer,
      (frame) =>
        frame.type === "presence" &&
        Array.isArray(frame.presences) &&
        (frame.presences[0] as { peerId?: string } | undefined)?.peerId ===
          b.userId &&
        (frame.presences[0] as { online?: boolean } | undefined)?.online ===
          false,
    );
    const b2Closed = new Promise<void>((resolve) =>
      b2.once("close", () => resolve()),
    );
    b2.close();
    await b2Closed;
    const status = (await offline).presences as Array<{
      online: boolean;
      lastSeenAt: string | null;
    }>;
    expect(status[0]?.online).toBe(false);
    expect(status[0]?.lastSeenAt).toBeTruthy();
    viewer.close();
  });

  it("does not push presence changes when messages have flowed in only one direction", async () => {
    const a = await createAccount();
    const b = await createAccount();
    await pool!.query(
      "INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy) VALUES($1,$2,$3,'YQ==','YQ==')",
      [a.userId, b.userId, randomId()],
    );
    const url = await listen();
    const viewer = (await connectAuth(a.token, url)).socket;
    const snapshot = nextFrame(viewer, (frame) => frame.type === "presence");
    sendFrame(viewer, { type: "presence_subscribe", peerIds: [b.userId] });
    expect((await snapshot).presences).toEqual([
      { peerId: b.userId, online: false, lastSeenAt: null },
    ]);
    const target = (await connectAuth(b.token, url)).socket;
    expect(
      (frameBuffers.get(viewer) ?? []).filter(
        (frame) => frame.type === "presence",
      ),
    ).toEqual([]);
    expect(viewer.readyState).toBe(WebSocket.OPEN);
    target.close();
    viewer.close();
  });

  it("clears a closed socket's presence subscription without affecting another tab", async () => {
    const a = await createAccount();
    const b = await createAccount();
    await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'YQ==','YQ=='),($2,$1,$4,'Yg==','Yg==')`,
      [a.userId, b.userId, randomId(), randomId()],
    );
    const url = await listen();
    const subscriber = (await connectAuth(a.token, url)).socket;
    const idleTab = (await connectAuth(a.token, url)).socket;
    const snapshot = nextFrame(
      subscriber,
      (frame) => frame.type === "presence",
    );
    const idleSnapshot = nextFrame(
      idleTab,
      (frame) => frame.type === "presence",
    );
    sendFrame(subscriber, { type: "presence_subscribe", peerIds: [b.userId] });
    sendFrame(idleTab, { type: "presence_subscribe", peerIds: [b.userId] });
    expect((await snapshot).presences).toEqual([
      { peerId: b.userId, online: false, lastSeenAt: null },
    ]);
    expect((await idleSnapshot).presences).toEqual([
      { peerId: b.userId, online: false, lastSeenAt: null },
    ]);

    const closed = new Promise<void>((resolve) =>
      subscriber.once("close", () => resolve()),
    );
    subscriber.close();
    await closed;
    const idleUpdate = nextFrame(
      idleTab,
      (frame) =>
        frame.type === "presence" &&
        (frame.presences as Array<{ online: boolean }>)[0]?.online === true,
    );
    const target = (await connectAuth(b.token, url)).socket;
    expect((await idleUpdate).presences).toEqual([
      { peerId: b.userId, online: true, lastSeenAt: null },
    ]);
    expect(idleTab.readyState).toBe(WebSocket.OPEN);
    target.close();
    idleTab.close();
  });

  it("clears read limits, user counts, and presence subscriptions after the last socket closes", async () => {
    const a = await createAccount();
    const b = await createAccount();
    const inserted = await pool!.query<{ seq: string }>(
      "INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy) VALUES($1,$2,$3,'YQ==','YQ==') RETURNING seq::text AS seq",
      [b.userId, a.userId, randomId()],
    );
    const url = await listen();
    const reader = (await connectAuth(a.token, url)).socket;
    const sender = (await connectAuth(b.token, url)).socket;
    const initial = nextFrame(reader, (frame) => frame.type === "presence");
    sendFrame(reader, { type: "presence_subscribe", peerIds: [b.userId] });
    await initial;
    const readUpdate = nextFrame(sender, (frame) => frame.type === "read");
    sendFrame(reader, {
      type: "read",
      peerId: b.userId,
      upToSeq: inserted.rows[0]!.seq,
    });
    await readUpdate;
    const readerClosed = new Promise<void>((resolve) =>
      reader.once("close", () => resolve()),
    );
    reader.close();
    await readerClosed;
    expect(getWebSocketMemoryState(app!)).toEqual({
      users: 1,
      readWindows: 0,
      subscribedConnections: 0,
    });
    const senderClosed = new Promise<void>((resolve) =>
      sender.once("close", () => resolve()),
    );
    sender.close();
    await senderClosed;
    expect(getWebSocketMemoryState(app!)).toEqual({
      users: 0,
      readWindows: 0,
      subscribedConnections: 0,
    });
  });

  it("accepts 500 presence keys and rejects 501 without closing the socket", async () => {
    const account = await createAccount();
    const socket = (await connectAuth(account.token, await listen())).socket;
    const maximum = nextFrame(socket, (frame) => frame.type === "presence");
    sendFrame(socket, {
      type: "presence_subscribe",
      peerIds: Array.from({ length: 500 }, () => "ab".repeat(32)),
    });
    expect(((await maximum).presences as unknown[]).length).toBe(500);

    const rejected = nextFrame(
      socket,
      (frame) => frame.type === "error" && frame.code === "invalid_frame",
    );
    sendFrame(socket, {
      type: "presence_subscribe",
      peerIds: Array.from({ length: 501 }, () => "ab".repeat(32)),
    });
    await rejected;
    expect(socket.readyState).toBe(WebSocket.OPEN);
    socket.close();
  });

  it("serializes duplicate auth frames and removes closed connections from the limit", async () => {
    const account = await createAccount();
    const url = await listen();
    const sockets: WebSocket[] = [];
    for (let index = 0; index < 5; index++) {
      const socket = connect(url);
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      const authOk = nextFrame(socket, (frame) => frame.type === "auth_ok");
      const duplicateAuthError = nextFrame(
        socket,
        (frame) => frame.type === "error" && frame.code === "invalid_frame",
      );
      const auth = JSON.stringify({ type: "auth", token: account.token });
      socket.send(auth);
      socket.send(auth);
      await authOk;
      await duplicateAuthError;
    }
    await Promise.all(
      sockets.map(
        (socket) =>
          new Promise<void>((resolve) => {
            socket.once("close", () => resolve());
            socket.close();
          }),
      ),
    );
    const reopened = (await connectAuth(account.token, url)).socket;
    expect(reopened.readyState).toBe(WebSocket.OPEN);
    reopened.close();
  });

  it("closes WebSocket with 4401 for an invalid token", async () => {
    const socket = connect(await listen(), { origin: "http://localhost:5173" });
    await new Promise<void>((resolve) => socket.once("open", resolve));
    const events: string[] = [];
    socket.on("message", (data) =>
      events.push(JSON.parse(data.toString()).type),
    );
    socket.on("close", (code) => events.push(`close:${code}`));
    const closed = new Promise<void>((resolve) =>
      socket.once("close", resolve),
    );
    socket.send(JSON.stringify({ type: "auth", token: "A".repeat(43) }));
    await closed;
    expect(events).toEqual(["session_ended", "close:4401"]);
  });

  it("notifies an invalid-token WebSocket before its 4401 close", async () => {
    const socket = connect(await listen(), { origin: "http://localhost:5173" });
    await new Promise<void>((resolve) => socket.once("open", resolve));
    const events: string[] = [];
    const closed = new Promise<void>((resolve) => {
      socket.on("message", (data) =>
        events.push(JSON.parse(data.toString()).type),
      );
      socket.on("close", (code) => {
        events.push(`close:${code}`);
        resolve();
      });
    });
    socket.send(JSON.stringify({ type: "auth", token: "A".repeat(43) }));
    await closed;
    expect(events).toEqual(["session_ended", "close:4401"]);
  });

  it("closes unauthenticated WebSocket after configured timeout", async () => {
    const timeoutApp = await buildApp({
      databaseUrl: databaseUrl!,
      wsAuthTimeoutMs: 40,
    });
    try {
      const address = await timeoutApp.listen({ port: 0, host: "127.0.0.1" });
      const socket = connect(`${address.replace("http", "ws")}/ws`, {
        origin: "http://localhost:5173",
      });
      await new Promise<void>((resolve) => socket.once("open", resolve));
      const closed = new Promise<number>((resolve) =>
        socket.once("close", (code) => resolve(code)),
      );
      expect(await closed).toBe(4401);
    } finally {
      await timeoutApp.close();
    }
  });

  it("closes a WebSocket that sends a frame before auth", async () => {
    const socket = connect(await listen(), { origin: "http://localhost:5173" });
    await new Promise<void>((resolve) => socket.once("open", resolve));
    const closed = new Promise<number>((resolve) =>
      socket.once("close", (code) => resolve(code)),
    );
    socket.send(
      JSON.stringify({ type: "read", peerId: "ab".repeat(32), upToSeq: "1" }),
    );
    expect(await closed).toBe(4401);
  });

  it("rejects a WebSocket handshake with an unexpected Origin", async () => {
    const socket = connect(await listen(), { origin: "https://evil.example" });
    socket.on("error", () => {
      // The expected HTTP 403 prevents the WebSocket upgrade.
    });
    const failed = new Promise<number>((resolve) =>
      socket.once("unexpected-response", (_request, response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      }),
    );
    expect(await failed).toBe(403);
    socket.terminate();
  });

  it("delivers an online message without senderCopy and confirms sent", async () => {
    const sender = await createAccount();
    const recipient = await createAccount();
    const url = await listen();
    const senderWs = (await connectAuth(sender.token, url)).socket;
    const recipientWs = (await connectAuth(recipient.token, url)).socket;
    const sent = nextFrame(senderWs, (frame) => frame.type === "sent");
    const message = nextFrame(recipientWs, (frame) => frame.type === "message");
    sendFrame(senderWs, payload(recipient.userId));
    const [sentFrame, messageFrame] = await Promise.all([sent, message]);
    expect(sentFrame.clientMsgId).toBeDefined();
    expect(messageFrame).not.toHaveProperty("senderCopy");
    expect(messageFrame.from).toBe(sender.userId);
    senderWs.close();
    recipientWs.close();
  });

  it("sends delivered to sender after recipient ack", async () => {
    const sender = await createAccount();
    const recipient = await createAccount();
    const url = await listen();
    const a = (await connectAuth(sender.token, url)).socket;
    const b = (await connectAuth(recipient.token, url)).socket;
    const sent = nextFrame(a, (f) => f.type === "sent");
    const message = nextFrame(b, (f) => f.type === "message");
    sendFrame(a, payload(recipient.userId));
    const [sentFrame, messageFrame] = await Promise.all([sent, message]);
    const delivered = nextFrame(a, (f) => f.type === "delivered");
    sendFrame(b, { type: "ack", ids: [messageFrame.id] });
    expect((await delivered).clientMsgId).toBe(sentFrame.clientMsgId);
    a.close();
    b.close();
  });

  it("broadcasts conversation clearing to the user's other sockets, not the peer", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'a','a'),($2,$1,$4,'b','b')`,
      [alice.userId, bob.userId, randomId(), randomId()],
    );
    const url = await listen();
    const first = (await connectAuth(alice.token, url)).socket;
    const second = (await connectAuth(alice.token, url)).socket;
    const peer = (await connectAuth(bob.token, url)).socket;
    const firstClear = nextFrame(
      first,
      (frame) => frame.type === "conversation_cleared",
    );
    const secondClear = nextFrame(
      second,
      (frame) => frame.type === "conversation_cleared",
    );
    const response = await app.inject({
      method: "DELETE",
      url: `/conversations/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    const frames = await Promise.all([firstClear, secondClear]);
    expect(frames).toEqual(
      expect.arrayContaining([
        {
          type: "conversation_cleared",
          peerId: bob.userId,
          clearedBeforeSeq: response.json().clearedBeforeSeq,
          hidden: false,
        },
      ]),
    );
    expect(
      (frameBuffers.get(peer) ?? []).some(
        (frame) => frame.type === "conversation_cleared",
      ),
    ).toBe(false);
    first.close();
    second.close();
    peer.close();
  });

  it("suppresses cleared offline mail but delivers new live messages as sent, not delivered", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const url = await listen();
    const sender = (await connectAuth(bob.token, url)).socket;
    const sent = nextFrame(sender, (frame) => frame.type === "sent");
    sendFrame(sender, payload(alice.userId));
    const oldSent = await sent;
    expect(oldSent).toHaveProperty("type", "sent");
    const oldRow = await pool!.query<{ seq: string }>(
      "SELECT seq::text AS seq FROM messages WHERE id=$1",
      [oldSent.id],
    );
    const clear = await app.inject({
      method: "DELETE",
      url: `/conversations/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { clearedBeforeSeq: "9223372036854775807" },
    });
    expect(BigInt(clear.json().clearedBeforeSeq)).toBe(
      BigInt(oldRow.rows[0]!.seq),
    );
    const recipient = (await connectAuth(alice.token, url)).socket;
    const live = nextFrame(recipient, (frame) => frame.type === "message");
    const newSent = nextFrame(
      sender,
      (frame) =>
        frame.type === "sent" &&
        frame.clientMsgId === "00000000000000000000000000000001",
    );
    sendFrame(
      sender,
      payload(alice.userId, "00000000000000000000000000000001"),
    );
    const [incoming, sentFrame] = await Promise.all([live, newSent]);
    expect(BigInt(incoming.seq as string)).toBeGreaterThan(
      BigInt(clear.json().clearedBeforeSeq),
    );
    expect(incoming.id).toBe(sentFrame.id);
    const oldStillUndelivered = await pool!.query<{
      delivered_at: Date | null;
    }>("SELECT delivered_at FROM messages WHERE id=$1", [oldSent.id]);
    expect(oldStillUndelivered.rows[0]?.delivered_at).toBeNull();
    sender.close();
    recipient.close();
  });

  it("delivers every online send and preserves sequential mailbox order", async () => {
    const sender = await createAccount();
    const onlineRecipient = await createAccount();
    const offlineRecipient = await createAccount();
    const url = await listen();
    const senderSocket = (await connectAuth(sender.token, url)).socket;
    const onlineSocket = (await connectAuth(onlineRecipient.token, url)).socket;
    const onlineOrder: string[] = [];
    const buffered = frameBuffers.get(onlineSocket) ?? [];
    for (const frame of buffered) {
      if (frame.type === "message" && typeof frame.ciphertext === "string")
        onlineOrder.push(frame.ciphertext);
    }
    frameBuffers.set(
      onlineSocket,
      buffered.filter((frame) => frame.type !== "message"),
    );
    const expectedOrder = Array.from({ length: 10 }, (_, index) =>
      Buffer.from([index + 1]).toString("base64"),
    );
    const onlineReceived = new Promise<void>((resolve) => {
      onlineSocket.on("message", (data) => {
        const frame = JSON.parse(data.toString());
        if (frame.type !== "message") return;
        onlineOrder.push(frame.ciphertext);
        const received = new Set(onlineOrder);
        if (expectedOrder.every((ciphertext) => received.has(ciphertext)))
          resolve();
      });
    });
    const sendPromises = Array.from({ length: 10 }, (_, index) =>
      nextFrame(
        senderSocket,
        (frame) =>
          frame.type === "sent" &&
          frame.clientMsgId === index.toString(16).padStart(32, "0"),
      ),
    );
    for (let index = 0; index < 10; index++) {
      sendFrame(senderSocket, {
        ...payload(
          onlineRecipient.userId,
          index.toString(16).padStart(32, "0"),
        ),
        ciphertext: Buffer.from([index + 1]).toString("base64"),
      });
      sendFrame(senderSocket, {
        ...payload(
          offlineRecipient.userId,
          (index + 100).toString(16).padStart(32, "0"),
        ),
        ciphertext: Buffer.from([index + 1]).toString("base64"),
      });
    }
    await Promise.all(sendPromises);
    await onlineReceived;
    expect(new Set(onlineOrder)).toEqual(new Set(expectedOrder));

    const offlineSocket = connect(url);
    await new Promise<void>((resolve, reject) => {
      offlineSocket.once("open", resolve);
      offlineSocket.once("error", reject);
    });
    const authOk = nextFrame(
      offlineSocket,
      (frame) => frame.type === "auth_ok",
    );
    const mailboxMessages = Array.from({ length: 10 }, () =>
      nextFrame(offlineSocket, (frame) => frame.type === "message"),
    );
    offlineSocket.send(
      JSON.stringify({ type: "auth", token: offlineRecipient.token }),
    );
    await authOk;
    expect(
      new Set(
        (await Promise.all(mailboxMessages)).map((frame) => frame.ciphertext),
      ),
    ).toEqual(new Set(expectedOrder));
    senderSocket.close();
    onlineSocket.close();
    offlineSocket.close();
  });

  it("delivers offline messages from the mailbox after auth", async () => {
    const sender = await createAccount();
    const recipient = await createAccount();
    const url = await listen();
    const a = (await connectAuth(sender.token, url)).socket;
    const sent = nextFrame(a, (f) => f.type === "sent");
    sendFrame(a, payload(recipient.userId));
    await sent;
    const b = connect(url, { origin: "http://localhost:5173" });
    await new Promise<void>((resolve, reject) => {
      b.once("open", resolve);
      b.once("error", reject);
    });
    const auth = nextFrame(b, (f) => f.type === "auth_ok");
    const message = nextFrame(b, (f) => f.type === "message");
    b.send(JSON.stringify({ type: "auth", token: recipient.token }));
    await auth;
    expect((await message).from).toBe(sender.userId);
    a.close();
    b.close();
  });

  it("sends mailbox batches only after ack of the prior batch", async () => {
    const sender = await createAccount();
    const recipient = await createAccount();
    const batchApp = await buildApp({
      databaseUrl: databaseUrl!,
      wsBatchSize: 2,
    });
    try {
      const base = await batchApp.listen({ port: 0, host: "127.0.0.1" });
      const url = `${base.replace("http", "ws")}/ws`;
      for (let i = 0; i < 3; i++)
        await pool!.query(
          "INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy) VALUES($1,$2,$3,$4,$5)",
          [
            sender.userId,
            recipient.userId,
            `${i}`.padStart(32, "0"),
            "YQ==",
            "Yg==",
          ],
        );
      const b = connect(url, { origin: "http://localhost:5173" });
      await new Promise<void>((resolve) => b.once("open", resolve));
      const initial: string[] = [];
      const batchComplete = new Promise<void>((resolve) => {
        b.on("message", (data) => {
          const f = JSON.parse(data.toString());
          if (f.type === "message") {
            initial.push(f.id);
            if (initial.length === 2) resolve();
          }
        });
      });
      const authOk = nextFrame(b, (f) => f.type === "auth_ok");
      b.send(JSON.stringify({ type: "auth", token: recipient.token }));
      await authOk;
      await batchComplete;
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(initial).toHaveLength(2);
      const third = nextFrame(b, (f) => f.type === "message");
      sendFrame(b, { type: "ack", ids: initial });
      expect(await third).toHaveProperty("type", "message");
      b.close();
    } finally {
      await batchApp.close();
    }
  });

  it("does not redeliver an already delivered message on repeated clientMsgId", async () => {
    const sender = await createAccount();
    const recipient = await createAccount();
    const url = await listen();
    const a = (await connectAuth(sender.token, url)).socket;
    const b = (await connectAuth(recipient.token, url)).socket;
    const id = randomId();
    let receivedMessages = 0;
    b.on("message", (data) => {
      if ((JSON.parse(data.toString()) as { type?: string }).type === "message")
        receivedMessages += 1;
    });
    const sent1 = nextFrame(a, (f) => f.type === "sent");
    const message = nextFrame(b, (f) => f.type === "message");
    sendFrame(a, payload(recipient.userId, id));
    const first = await sent1;
    const firstMessage = await message;
    const delivered = nextFrame(a, (f) => f.type === "delivered");
    sendFrame(b, { type: "ack", ids: [firstMessage.id] });
    await delivered;
    const sent2 = nextFrame(a, (f) => f.type === "sent");
    sendFrame(a, payload(recipient.userId, id));
    const second = await sent2;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(second.id).toBe(first.id);
    expect(receivedMessages).toBe(1);
    expect(
      (
        await pool!.query(
          "SELECT count(*)::int AS count FROM messages WHERE sender_id=$1 AND client_msg_id=$2",
          [sender.userId, id],
        )
      ).rows[0].count,
    ).toBe(1);
    a.close();
    b.close();
  });

  it("does not fetch a mailbox batch after acking a live message", async () => {
    const sender = await createAccount();
    const recipient = await createAccount();
    const url = await listen();
    const senderSocket = (await connectAuth(sender.token, url)).socket;
    const recipientSocket = (await connectAuth(recipient.token, url)).socket;
    const received: Record<string, unknown>[] = [];
    recipientSocket.on("message", (data) => {
      const frame = JSON.parse(data.toString()) as Record<string, unknown>;
      if (frame.type === "message") received.push(frame);
    });

    for (let index = 0; index < 2; index += 1) {
      const sent = nextFrame(senderSocket, (frame) => frame.type === "sent");
      sendFrame(senderSocket, payload(recipient.userId));
      await sent;
    }
    await vi.waitFor(() => expect(received).toHaveLength(2));
    sendFrame(recipientSocket, { type: "ack", ids: [received[0].id] });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received.map((frame) => frame.id)).toHaveLength(2);
    expect(received.map((frame) => frame.id)).toEqual([
      expect.any(String),
      expect.any(String),
    ]);
    senderSocket.close();
    recipientSocket.close();
  });

  it("returns client_msg_id_conflict when a retry changes recipient", async () => {
    const sender = await createAccount();
    const firstRecipient = await createAccount();
    const secondRecipient = await createAccount();
    const url = await listen();
    const senderSocket = (await connectAuth(sender.token, url)).socket;
    const firstSocket = (await connectAuth(firstRecipient.token, url)).socket;
    const secondSocket = (await connectAuth(secondRecipient.token, url)).socket;
    const clientMsgId = randomId();
    const originalSent = nextFrame(
      senderSocket,
      (frame) => frame.type === "sent",
    );
    const originalMessage = nextFrame(
      firstSocket,
      (frame) => frame.type === "message",
    );
    sendFrame(senderSocket, payload(firstRecipient.userId, clientMsgId));
    await originalSent;
    await originalMessage;
    const conflict = nextFrame(senderSocket, (frame) => frame.type === "error");
    sendFrame(senderSocket, payload(secondRecipient.userId, clientMsgId));
    expect(await conflict).toMatchObject({
      code: "client_msg_id_conflict",
      clientMsgId,
    });
    senderSocket.close();
    firstSocket.close();
    secondSocket.close();
  });

  it("returns recipient_not_found for an unknown recipient", async () => {
    const sender = await createAccount();
    const a = (await connectAuth(sender.token, await listen())).socket;
    const error = nextFrame(a, (f) => f.type === "error");
    sendFrame(a, payload("f".repeat(64)));
    expect(await error).toMatchObject({ code: "recipient_not_found" });
    a.close();
  });

  it("rejects ciphertext larger than 64 KiB", async () => {
    const sender = await createAccount();
    const recipient = await createAccount();
    const a = (await connectAuth(sender.token, await listen())).socket;
    const error = nextFrame(a, (f) => f.type === "error");
    sendFrame(a, {
      ...payload(recipient.userId),
      ciphertext: Buffer.alloc(64 * 1024 + 1, 1).toString("base64"),
    });
    expect(await error).toMatchObject({ code: "invalid_frame" });
    a.close();
  });

  it("accepts ciphertext and senderCopy at exactly 64 KiB", async () => {
    const sender = await createAccount();
    const recipient = await createAccount();
    const url = await listen();
    const a = (await connectAuth(sender.token, url)).socket;
    const b = (await connectAuth(recipient.token, url)).socket;
    const maximumField = Buffer.alloc(64 * 1024, 7).toString("base64");
    const sent = nextFrame(a, (frame) => frame.type === "sent");
    const message = nextFrame(b, (frame) => frame.type === "message");
    sendFrame(a, {
      ...payload(recipient.userId),
      ciphertext: maximumField,
      senderCopy: maximumField,
    });
    await sent;
    expect((await message).ciphertext).toBe(maximumField);
    a.close();
    b.close();
  });

  it("returns internal_error with clientMsgId when frame processing hits a database error", async () => {
    const sender = await createAccount();
    const recipient = await createAccount();
    const a = (await connectAuth(sender.token, await listen())).socket;
    const clientMsgId = randomId();
    const ready = nextFrame(a, (frame) => frame.type === "presence");
    sendFrame(a, {
      type: "presence_subscribe",
      peerIds: [recipient.userId],
    });
    await ready;
    await pool!.query("ALTER TABLE messages RENAME TO messages_test_hold");
    try {
      const error = nextFrame(a, (frame) => frame.type === "error");
      sendFrame(a, payload(recipient.userId, clientMsgId));
      expect(await error).toMatchObject({
        code: "internal_error",
        clientMsgId,
      });
    } finally {
      await pool!.query("ALTER TABLE messages_test_hold RENAME TO messages");
      a.close();
    }
  });

  it("reports malformed JSON and keeps the server healthy", async () => {
    const sender = await createAccount();
    const a = (await connectAuth(sender.token, await listen())).socket;
    const error = nextFrame(a, (f) => f.type === "error");
    a.send("{");
    expect(await error).toMatchObject({ code: "invalid_frame" });
    expect(
      (await app.inject({ method: "GET", url: "/health" })).statusCode,
    ).toBe(200);
    a.close();
  });

  it("does not mark another recipient's message delivered on ack", async () => {
    const sender = await createAccount();
    const recipient = await createAccount();
    const stranger = await createAccount();
    const url = await listen();
    const a = (await connectAuth(sender.token, url)).socket;
    const b = (await connectAuth(recipient.token, url)).socket;
    const c = (await connectAuth(stranger.token, url)).socket;
    const sent = nextFrame(a, (f) => f.type === "sent");
    const message = nextFrame(b, (f) => f.type === "message");
    sendFrame(a, payload(recipient.userId));
    await sent;
    const m = await message;
    sendFrame(c, { type: "ack", ids: [m.id] });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      (
        await pool!.query("SELECT delivered_at FROM messages WHERE id=$1", [
          m.id,
        ])
      ).rows[0].delivered_at,
    ).toBeNull();
    a.close();
    b.close();
    c.close();
  });

  it("closes token WebSockets on logout", async () => {
    const account = await createAccount();
    const socket = (await connectAuth(account.token, await listen())).socket;
    const events: string[] = [];
    socket.on("message", (data) =>
      events.push(JSON.parse(data.toString()).type),
    );
    socket.on("close", (code) => events.push(`close:${code}`));
    const closed = new Promise<void>((resolve) =>
      socket.once("close", resolve),
    );
    const response = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { authorization: `Bearer ${account.token}` },
    });
    expect(response.statusCode).toBe(204);
    await closed;
    expect(events).toEqual(["session_ended", "close:4401"]);
  });

  it("logout revokes the device", async () => {
    const first = await registerDevice();
    const second = await registerDevice();
    const response = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { authorization: `Bearer ${first.response.json().token}` },
    });
    expect(response.statusCode).toBe(204);
    const devices = await app.inject({
      method: "GET",
      url: "/devices",
      headers: { authorization: `Bearer ${second.response.json().token}` },
    });
    expect(devices.json().devices).not.toContainEqual(
      expect.objectContaining({ deviceId: first.deviceId }),
    );
    const login = await loginDevice(first.device);
    expect(login.response.statusCode).toBe(403);
    expect(login.response.json()).toEqual({ error: "device_revoked" });
  });

  it("logout ends every session and socket of the device", async () => {
    const first = await registerDevice();
    const second = await loginDevice(first.device);
    const url = await listen();
    const firstSocket = (await connectAuth(first.response.json().token, url))
      .socket;
    const secondSocket = (await connectAuth(second.response.json().token, url))
      .socket;
    const ended = [firstSocket, secondSocket].map((socket) =>
      nextFrame(socket, (frame) => frame.type === "session_ended"),
    );
    const closed = [firstSocket, secondSocket].map(
      (socket) =>
        new Promise<number>((resolve) =>
          socket.once("close", (code) => resolve(code)),
        ),
    );
    const response = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { authorization: `Bearer ${first.response.json().token}` },
    });
    expect(response.statusCode).toBe(204);
    await Promise.all(ended);
    expect(await Promise.all(closed)).toEqual([4401, 4401]);
    for (const token of [
      first.response.json().token,
      second.response.json().token,
    ]) {
      const me = await app.inject({
        method: "GET",
        url: "/me",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(me.statusCode).toBe(401);
    }
  });

  it("sends session_ended to a logged-out session before closing it", async () => {
    const account = await createAccount();
    const socket = (await connectAuth(account.token, await listen())).socket;
    const events: string[] = [];
    const closed = new Promise<void>((resolve) => {
      socket.on("message", (data) =>
        events.push(JSON.parse(data.toString()).type),
      );
      socket.on("close", (code) => {
        events.push(`close:${code}`);
        resolve();
      });
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { authorization: `Bearer ${account.token}` },
    });
    expect(response.statusCode).toBe(204);
    await closed;
    expect(events).toEqual(["session_ended", "close:4401"]);
  });

  it("closes a connection after 120 frames in ten seconds", async () => {
    const sender = await createAccount();
    const a = connect(await listen());
    await new Promise<void>((resolve, reject) => {
      a.once("open", resolve);
      a.once("error", reject);
    });
    const invalidFrameErrors = new Promise<void>((resolve) => {
      let count = 0;
      a.on("message", (data) => {
        const frame = JSON.parse(data.toString());
        if (frame.type === "error" && frame.code === "invalid_frame") {
          count += 1;
          if (count === 119) resolve();
        }
      });
    });
    const auth = JSON.stringify({ type: "auth", token: sender.token });
    for (let index = 0; index < 120; index++) a.send(auth);
    await invalidFrameErrors;
    const closed = new Promise<number>((resolve) =>
      a.once("close", (code) => resolve(code)),
    );
    sendFrame(a, { type: "unknown" });
    expect(await closed).toBe(4429);
  });

  it("rate limits WebSocket handshakes to 30 per minute per IP", async () => {
    const url = await listen();
    const sharedIp = "203.0.113.30";
    for (let index = 0; index < 30; index++) {
      const socket = connect(url, { forwardedFor: sharedIp });
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      const closed = new Promise<void>((resolve) =>
        socket.once("close", () => resolve()),
      );
      socket.close();
      await closed;
    }
    const limited = connect(url, { forwardedFor: sharedIp });
    limited.on("error", () => {
      // The expected HTTP 429 prevents the WebSocket upgrade.
    });
    const status = new Promise<number>((resolve) =>
      limited.once("unexpected-response", (_request, response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      }),
    );
    expect(await status).toBe(429);
  });

  it("returns 400 for malformed JSON", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/auth/challenge",
      headers: { "content-type": "application/json" },
      payload: '{"invalid":',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "invalid_request" });
  });

  describe("conversation unread counts", () => {
    type Conversation = { peerId: string; unreadCount: number };
    async function conversations(token: string) {
      const response = await app.inject({
        method: "GET",
        url: "/conversations",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      return response.json().conversations as Conversation[];
    }

    function expectUnread(
      rows: Conversation[],
      peerId: string,
      unreadCount: number,
    ) {
      expect(rows.find((row) => row.peerId === peerId)).toMatchObject({
        peerId,
        unreadCount,
      });
    }

    async function sendMessage(socket: WebSocket, to: string) {
      const sent = nextFrame(socket, (frame) => frame.type === "sent");
      sendFrame(socket, payload(to));
      return sent;
    }

    it("reports unread incoming messages per conversation", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const url = await listen();
      const bobSocket = (await connectAuth(bob.token, url)).socket;

      await sendMessage(bobSocket, alice.userId);
      await sendMessage(bobSocket, alice.userId);
      await sendMessage(bobSocket, alice.userId);

      expectUnread(await conversations(alice.token), bob.userId, 3);
      bobSocket.close();
    });

    it("does not count the user's own messages", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const url = await listen();
      const aliceSocket = (await connectAuth(alice.token, url)).socket;
      await sendMessage(aliceSocket, bob.userId);

      expectUnread(await conversations(alice.token), bob.userId, 0);
      expectUnread(await conversations(bob.token), alice.userId, 1);
      aliceSocket.close();
    });

    it("stops counting messages the user has read", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const url = await listen();
      const aliceSocket = (await connectAuth(alice.token, url)).socket;
      const bobSocket = (await connectAuth(bob.token, url)).socket;
      await sendMessage(bobSocket, alice.userId);
      const second = await sendMessage(bobSocket, alice.userId);
      const third = await sendMessage(bobSocket, alice.userId);

      const secondRead = nextFrame(bobSocket, (frame) => frame.type === "read");
      sendFrame(aliceSocket, {
        type: "read",
        peerId: bob.userId,
        upToSeq: String(second.seq),
      });
      await secondRead;
      expectUnread(await conversations(alice.token), bob.userId, 1);

      const thirdRead = nextFrame(bobSocket, (frame) => frame.type === "read");
      sendFrame(aliceSocket, {
        type: "read",
        peerId: bob.userId,
        upToSeq: String(third.seq),
      });
      await thirdRead;
      expectUnread(await conversations(alice.token), bob.userId, 0);
      aliceSocket.close();
      bobSocket.close();
    });

    it("counts only messages after a chat clear", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const url = await listen();
      const bobSocket = (await connectAuth(bob.token, url)).socket;
      await sendMessage(bobSocket, alice.userId);
      await sendMessage(bobSocket, alice.userId);

      const cleared = await app.inject({
        method: "DELETE",
        url: `/conversations/${bob.userId}`,
        headers: { authorization: `Bearer ${alice.token}` },
      });
      expect(cleared.statusCode).toBe(200);
      const afterClear = await conversations(alice.token);
      const clearedRow = afterClear.find((row) => row.peerId === bob.userId);
      if (clearedRow) expect(clearedRow.unreadCount).toBe(0);

      await sendMessage(bobSocket, alice.userId);
      expectUnread(await conversations(alice.token), bob.userId, 1);
      bobSocket.close();
    });

    it("does not count deleted messages", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const url = await listen();
      const bobSocket = (await connectAuth(bob.token, url)).socket;
      await sendMessage(bobSocket, alice.userId);
      const deleted = await sendMessage(bobSocket, alice.userId);

      const response = await app.inject({
        method: "DELETE",
        url: `/messages/${String(deleted.id)}`,
        headers: { authorization: `Bearer ${bob.token}` },
      });
      expect(response.statusCode).toBe(204);
      expectUnread(await conversations(alice.token), bob.userId, 1);
      bobSocket.close();
    });

    it("reports zero unread for saved messages", async () => {
      const alice = await createAccount();
      const url = await listen();
      const aliceSocket = (await connectAuth(alice.token, url)).socket;
      await sendMessage(aliceSocket, alice.userId);

      expectUnread(await conversations(alice.token), alice.userId, 0);
      aliceSocket.close();
    });

    it("keeps unread counts separate per peer", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const carol = await createAccount();
      const url = await listen();
      const bobSocket = (await connectAuth(bob.token, url)).socket;
      const carolSocket = (await connectAuth(carol.token, url)).socket;
      await sendMessage(bobSocket, alice.userId);
      await sendMessage(bobSocket, alice.userId);
      await sendMessage(carolSocket, alice.userId);

      const rows = await conversations(alice.token);
      expectUnread(rows, bob.userId, 2);
      expectUnread(rows, carol.userId, 1);
      bobSocket.close();
      carolSocket.close();
    });

    it("ignores messages the peer sent to other people", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const carol = await createAccount();
      const url = await listen();
      const bobSocket = (await connectAuth(bob.token, url)).socket;

      await sendMessage(bobSocket, alice.userId);
      await sendMessage(bobSocket, alice.userId);
      await sendMessage(bobSocket, carol.userId);
      await sendMessage(bobSocket, carol.userId);
      await sendMessage(bobSocket, carol.userId);

      expectUnread(await conversations(alice.token), bob.userId, 2);
      expectUnread(await conversations(carol.token), bob.userId, 3);
      bobSocket.close();
    });
  });

  it("rate limits challenge requests after 20 in one minute", async () => {
    const rateLimitApp = await buildApp({
      databaseUrl: databaseUrl!,
      trustProxy: true,
      now: () => clock,
    });
    try {
      for (let index = 0; index < 20; index += 1) {
        const response = await rateLimitApp.inject({
          method: "POST",
          url: "/auth/challenge",
          headers: { "x-forwarded-for": "198.51.100.24" },
          payload: {},
        });
        expect(response.statusCode).toBe(200);
      }
      const limited = await rateLimitApp.inject({
        method: "POST",
        url: "/auth/challenge",
        headers: { "x-forwarded-for": "198.51.100.24" },
        payload: {},
      });
      expect(limited.statusCode).toBe(429);
      expect(limited.json()).toEqual({ error: "rate_limited" });
    } finally {
      await rateLimitApp.close();
    }
  });

  it("lists conversations and serves isolated paginated history", async () => {
    const a = await createAccount();
    const b = await createAccount();
    const c = await createAccount();
    const rows = await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,$4,$5),($2,$1,$6,$7,$8),($1,$2,$9,$10,$11) RETURNING seq::text AS seq`,
      [
        a.userId,
        b.userId,
        randomBytes(16).toString("hex"),
        "in-payload",
        "a-copy",
        randomBytes(16).toString("hex"),
        "out-payload",
        "b-copy",
        randomBytes(16).toString("hex"),
        "in2",
        "a-copy2",
      ],
    );
    const conversations = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${a.token}` },
    });
    expect(conversations.json().conversations).toHaveLength(1);
    expect(conversations.json().conversations[0].peerId).toBe(b.userId);
    const history = await app.inject({
      method: "GET",
      url: `/history/${b.userId}?limit=2`,
      headers: { authorization: `Bearer ${a.token}` },
    });
    expect(history.json()).toMatchObject({
      hasMore: true,
      messages: [
        { seq: rows.rows[1].seq, direction: "in", payload: "out-payload" },
        { seq: rows.rows[2].seq, direction: "out", payload: "a-copy2" },
      ],
    });
    expect(JSON.stringify(history.json())).not.toContain("b-copy");
    const isolated = await app.inject({
      method: "GET",
      url: `/history/${a.userId}`,
      headers: { authorization: `Bearer ${c.token}` },
    });
    expect(isolated.json()).toEqual({
      messages: [],
      hasMore: false,
      peerReadUpToSeq: null,
    });
  });

  it("clears history and previews for one user while preserving the peer's messages", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'a1','a1'),($2,$1,$4,'b1','b1'),($1,$2,$5,'a2','a2')
       RETURNING seq::text AS seq`,
      [alice.userId, bob.userId, randomId(), randomId(), randomId()],
    );
    const clear = await app.inject({
      method: "DELETE",
      url: `/conversations/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(clear.statusCode).toBe(200);
    expect(clear.json()).toEqual({
      clearedBeforeSeq: inserted.rows[2]!.seq,
    });
    const repeated = await app.inject({
      method: "DELETE",
      url: `/conversations/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(repeated.json()).toEqual(clear.json());
    const aliceHistory = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(aliceHistory.json().messages).toEqual([]);
    const bobHistory = await app.inject({
      method: "GET",
      url: `/history/${alice.userId}`,
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(bobHistory.json().messages).toHaveLength(3);
    const hiddenConversations = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(hiddenConversations.json().conversations).toMatchObject([
      {
        peerId: bob.userId,
        lastSeq: inserted.rows[2]!.seq,
        lastChangeSeq: "0",
        cleared: true,
      },
    ]);
    expect(
      hiddenConversations.json().conversations[0].lastCreatedAt,
    ).not.toBeNull();
    expect(hiddenConversations.json().cleared).toEqual([
      {
        peerId: bob.userId,
        clearedBeforeSeq: inserted.rows[2]!.seq,
        hidden: false,
      },
    ]);

    const newMessage = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'new','new') RETURNING seq::text AS seq`,
      [bob.userId, alice.userId, randomId()],
    );
    const visibleHistory = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}?after=${inserted.rows[2]!.seq}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(
      visibleHistory
        .json()
        .messages.map((message: { seq: string }) => message.seq),
    ).toEqual([newMessage.rows[0]!.seq]);
    const visibleConversations = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(visibleConversations.json().conversations).toMatchObject([
      { peerId: bob.userId, lastSeq: newMessage.rows[0]!.seq },
    ]);
    expect(
      (
        await pool!.query(
          `SELECT count(*)::int AS count FROM messages
           WHERE (sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1)`,
          [alice.userId, bob.userId],
        )
      ).rows[0]?.count,
    ).toBe(4);
    expect(bobHistory.json().messages).toHaveLength(3);
  });

  it("does not create a clear for an empty chat or lower an existing clear", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const empty = await app.inject({
      method: "DELETE",
      url: `/conversations/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(empty.json()).toEqual({ clearedBeforeSeq: "0" });
    expect(
      (
        await pool!.query(
          "SELECT count(*)::int AS count FROM conversation_clears WHERE user_id=$1 AND peer_id=$2",
          [alice.userId, bob.userId],
        )
      ).rows[0]?.count,
    ).toBe(0);

    await pool!.query(
      `INSERT INTO conversation_clears(user_id,peer_id,cleared_before_seq)
       VALUES($1,$2,9999)`,
      [alice.userId, bob.userId],
    );
    await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'old','old')`,
      [alice.userId, bob.userId, randomId()],
    );
    const repeated = await app.inject({
      method: "DELETE",
      url: `/conversations/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(repeated.json()).toEqual({ clearedBeforeSeq: "9999" });
  });

  it("keeps a cleared chat with an empty, non-null preview", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'payload','copy') RETURNING seq::text AS seq`,
      [alice.userId, bob.userId, randomId()],
    );
    await app.inject({
      method: "DELETE",
      url: `/conversations/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });

    const response = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    const body = response.json();
    expect(body.conversations).toEqual([
      {
        peerId: bob.userId,
        lastSeq: inserted.rows[0]!.seq,
        lastCreatedAt: expect.any(String),
        lastChangeSeq: "0",
        cleared: true,
        unreadCount: 0,
      },
    ]);
    expect(body.conversations[0].lastCreatedAt).not.toBe("");
    expect(body.cleared).toEqual([
      {
        peerId: bob.userId,
        clearedBeforeSeq: inserted.rows[0]!.seq,
        hidden: false,
      },
    ]);
    expect(JSON.stringify(body.conversations[0])).not.toContain("payload");
    expect(JSON.stringify(body.conversations[0])).not.toContain("copy");
  });

  it("hides an erased chat only for its author and leaves peer stubs visible", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'author','author-copy'),($2,$1,$4,'peer','peer-copy')
       RETURNING seq::text AS seq`,
      [alice.userId, bob.userId, randomId(), randomId()],
    );
    await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {},
    });

    const aliceList = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(aliceList.json().conversations).toEqual([]);
    expect(aliceList.json().cleared).toMatchObject([
      { peerId: bob.userId, hidden: true },
    ]);

    const bobList = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(bobList.json().conversations).toMatchObject([
      {
        peerId: alice.userId,
        lastSeq: inserted.rows[1]!.seq,
        cleared: false,
      },
    ]);
    const bobHistory = await app.inject({
      method: "GET",
      url: `/history/${alice.userId}`,
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(
      bobHistory
        .json()
        .messages.map((entry: { deleted: boolean }) => entry.deleted),
    ).toEqual([true, false]);
  });

  it("shows a hidden chat again when the peer sends a new message", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'old','old-copy')`,
      [alice.userId, bob.userId, randomId()],
    );
    await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {},
    });
    const incoming = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'new','new-copy') RETURNING seq::text AS seq`,
      [bob.userId, alice.userId, randomId()],
    );

    const response = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(response.json().conversations).toMatchObject([
      { peerId: bob.userId, lastSeq: incoming.rows[0]!.seq, cleared: false },
    ]);
  });

  it("shows a hidden chat again when the author sends a new message", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'old','old-copy')`,
      [alice.userId, bob.userId, randomId()],
    );
    await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {},
    });
    const outgoing = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'new','new-copy') RETURNING seq::text AS seq`,
      [alice.userId, bob.userId, randomId()],
    );

    const response = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(response.json().conversations).toMatchObject([
      { peerId: bob.userId, lastSeq: outgoing.rows[0]!.seq, cleared: false },
    ]);
  });

  it("restores the cleared preview when a hidden chat is cleared again", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'payload','copy') RETURNING seq::text AS seq`,
      [alice.userId, bob.userId, randomId()],
    );
    await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {},
    });
    await app.inject({
      method: "DELETE",
      url: `/conversations/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });

    const response = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(response.json().conversations).toMatchObject([
      {
        peerId: bob.userId,
        lastSeq: inserted.rows[0]!.seq,
        lastCreatedAt: expect.any(String),
        lastChangeSeq: "0",
        cleared: true,
      },
    ]);
    expect(response.json().cleared).toMatchObject([
      { peerId: bob.userId, hidden: false },
    ]);
  });

  it("broadcasts hidden=false when clearing to both of the user's sockets", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'payload','copy')`,
      [alice.userId, bob.userId, randomId()],
    );
    const url = await listen();
    const first = (await connectAuth(alice.token, url)).socket;
    const second = (await connectAuth(alice.token, url)).socket;
    const firstClear = nextFrame(
      first,
      (frame) => frame.type === "conversation_cleared",
    );
    const secondClear = nextFrame(
      second,
      (frame) => frame.type === "conversation_cleared",
    );

    await app.inject({
      method: "DELETE",
      url: `/conversations/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });

    const frames = await Promise.all([firstClear, secondClear]);
    expect(frames[0]).toMatchObject({
      type: "conversation_cleared",
      peerId: bob.userId,
      hidden: false,
    });
    expect(frames[1]).toEqual(frames[0]);
    first.close();
    second.close();
  });

  it("broadcasts hidden=true when erasing a chat", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'payload','copy')`,
      [alice.userId, bob.userId, randomId()],
    );
    const socket = (await connectAuth(alice.token, await listen())).socket;
    const cleared = nextFrame(
      socket,
      (frame) => frame.type === "conversation_cleared",
    );

    await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {},
    });

    expect(await cleared).toMatchObject({
      type: "conversation_cleared",
      peerId: bob.userId,
      hidden: true,
    });
    socket.close();
  });

  it("does not change another user's conversation list or clear markers", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'b','b-copy')`,
      [bob.userId, alice.userId, randomId()],
    );
    const before = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${bob.token}` },
    });
    await app.inject({
      method: "DELETE",
      url: `/conversations/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {},
    });
    const after = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${bob.token}` },
    });

    expect(before.json().conversations).toMatchObject([
      { peerId: alice.userId, cleared: false },
    ]);
    expect(after.json()).toEqual(before.json());
    expect(after.json().cleared).toEqual([]);
  });

  it("defaults directly inserted conversation clear rows to hidden=false", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ hidden: boolean }>(
      `INSERT INTO conversation_clears(user_id,peer_id,cleared_before_seq)
       VALUES($1,$2,123) RETURNING hidden`,
      [alice.userId, bob.userId],
    );
    expect(inserted.rows[0]!.hidden).toBe(false);
  });

  it("keeps Favorites after clearing and hides them after erasing", async () => {
    const alice = await createAccount();
    const inserted = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$1,$2,'note','note-copy') RETURNING seq::text AS seq`,
      [alice.userId, randomId()],
    );
    const headers = { authorization: `Bearer ${alice.token}` };
    await app.inject({
      method: "DELETE",
      url: `/conversations/${alice.userId}`,
      headers,
    });
    const cleared = await app.inject({
      method: "GET",
      url: "/conversations",
      headers,
    });
    expect(cleared.json().conversations).toMatchObject([
      {
        peerId: alice.userId,
        lastSeq: inserted.rows[0]!.seq,
        cleared: true,
      },
    ]);

    await app.inject({
      method: "POST",
      url: `/conversations/${alice.userId}/erase`,
      headers,
      payload: {},
    });
    const erased = await app.inject({
      method: "GET",
      url: "/conversations",
      headers,
    });
    expect(erased.json().conversations).toEqual([]);
  });

  it("clears numeric 99 and 999 boundaries without hiding sequence 100 or 1000", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const insertAt = async (previous: number, expected: string) => {
      await pool!.query(
        "SELECT setval(pg_get_serial_sequence('messages','seq'), $1, true)",
        [previous],
      );
      const inserted = await pool!.query<{ seq: string }>(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$2,$3,'cipher','copy') RETURNING seq::text AS seq`,
        [alice.userId, bob.userId, randomId()],
      );
      expect(inserted.rows[0]?.seq).toBe(expected);
    };
    const clear = async (expected: string) => {
      const response = await app.inject({
        method: "DELETE",
        url: `/conversations/${bob.userId}`,
        headers: { authorization: `Bearer ${alice.token}` },
      });
      expect(response.json()).toEqual({ clearedBeforeSeq: expected });
    };

    await insertAt(98, "99");
    await clear("99");
    await insertAt(99, "100");
    const after99 = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}?after=99`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(
      after99.json().messages.map((message: { seq: string }) => message.seq),
    ).toEqual(["100"]);
    const before100 = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}?before=100`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(before100.json().messages).toEqual([]);

    await insertAt(998, "999");
    await clear("999");
    await insertAt(999, "1000");
    const after999 = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}?after=999`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(
      after999.json().messages.map((message: { seq: string }) => message.seq),
    ).toEqual(["1000"]);
    const preview = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(preview.json().conversations).toMatchObject([
      { peerId: bob.userId, lastSeq: "1000" },
    ]);
  });

  it("returns the newest history page first and paginates every message exactly once", async () => {
    const a = await createAccount();
    const b = await createAccount();
    await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       SELECT CASE WHEN n % 2 = 0 THEN $1 ELSE $2 END,
              CASE WHEN n % 2 = 0 THEN $2 ELSE $1 END,
              md5(random()::text || n::text), 'cipher', 'copy'
       FROM generate_series(1,55) AS n`,
      [a.userId, b.userId],
    );
    const expected = await pool!.query<{ seq: string }>(
      `SELECT seq::text AS seq FROM messages
       WHERE (sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1)
       ORDER BY seq::bigint ASC`,
      [a.userId, b.userId],
    );

    const pages: string[][] = [];
    let before: string | undefined;
    let hasMore = true;
    while (hasMore) {
      const url = new URL(`/history/${b.userId}`, "http://localhost");
      url.searchParams.set("limit", "7");
      if (before) url.searchParams.set("before", before);
      const response = await app.inject({
        method: "GET",
        url: `${url.pathname}${url.search}`,
        headers: { authorization: `Bearer ${a.token}` },
      });
      expect(response.statusCode).toBe(200);
      const page = response.json() as {
        messages: Array<{ seq: string }>;
        hasMore: boolean;
      };
      expect(page.messages.length).toBeGreaterThan(0);
      pages.push(page.messages.map((message) => message.seq));
      before = page.messages[0]!.seq;
      hasMore = page.hasMore;
    }

    for (const page of pages) {
      expect(page).toEqual(
        page.slice().sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)),
      );
    }
    expect(pages.reverse().flat()).toEqual(expected.rows.map((row) => row.seq));
    const cursor = expected.rows[48]!.seq;
    const forward = await app.inject({
      method: "GET",
      url: `/history/${b.userId}?after=${cursor}&limit=7`,
      headers: { authorization: `Bearer ${a.token}` },
    });
    expect(forward.statusCode).toBe(200);
    expect(
      forward.json().messages.map((message: { seq: string }) => message.seq),
    ).toEqual(expected.rows.slice(49).map((row) => row.seq));
  });

  it("paginates numeric sequence boundaries and clamps read markers numerically", async () => {
    const sender = await createAccount();
    const reader = await createAccount();
    const insertMessages = async (count: number) => {
      await pool!.query(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         SELECT $1,$2,md5(random()::text || n::text), 'cipher','copy'
         FROM generate_series(1,$3) AS n`,
        [sender.userId, reader.userId, count],
      );
    };
    const setSequence = async (value: number) => {
      await pool!.query(
        "SELECT setval(pg_get_serial_sequence('messages','seq'), $1, true)",
        [value],
      );
    };

    await setSequence(97);
    await insertMessages(4);
    await setSequence(230);
    await insertMessages(1);
    await setSequence(997);
    await insertMessages(4);

    const conversations = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${sender.token}` },
    });
    expect(conversations.json().conversations).toMatchObject([
      { peerId: reader.userId, lastSeq: "1001" },
    ]);

    const pages: Array<{ seqs: string[]; hasMore: boolean }> = [];
    let before: string | undefined;
    let hasMore = true;
    while (hasMore) {
      const url = new URL(`/history/${reader.userId}`, "http://localhost");
      url.searchParams.set("limit", "4");
      if (before) url.searchParams.set("before", before);
      const response = await app.inject({
        method: "GET",
        url: `${url.pathname}${url.search}`,
        headers: { authorization: `Bearer ${sender.token}` },
      });
      expect(response.statusCode).toBe(200);
      const page = response.json() as {
        messages: Array<{ seq: string }>;
        hasMore: boolean;
      };
      expect(page.messages.length).toBeGreaterThan(0);
      pages.push({
        seqs: page.messages.map((message) => message.seq),
        hasMore: page.hasMore,
      });
      before = page.messages[0]!.seq;
      hasMore = page.hasMore;
    }
    expect(pages[0]?.seqs).toEqual(["998", "999", "1000", "1001"]);
    expect(
      pages
        .map((page) => page.seqs)
        .reverse()
        .flat(),
    ).toEqual(["98", "99", "100", "101", "231", "998", "999", "1000", "1001"]);

    const forwardPages: string[][] = [];
    let after = "0";
    let more = true;
    while (more) {
      const response = await app.inject({
        method: "GET",
        url: `/history/${reader.userId}?after=${after}&limit=4`,
        headers: { authorization: `Bearer ${sender.token}` },
      });
      expect(response.statusCode).toBe(200);
      const page = response.json() as {
        messages: Array<{ seq: string }>;
        hasMore: boolean;
      };
      expect(page.messages.length).toBeGreaterThan(0);
      const seqs = page.messages.map((message) => message.seq);
      expect(seqs).toEqual(
        seqs.slice().sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)),
      );
      forwardPages.push(seqs);
      after = seqs.at(-1)!;
      more = page.hasMore;
    }
    const forwardSeqs = forwardPages.flat();
    expect(forwardSeqs).toEqual([
      "98",
      "99",
      "100",
      "101",
      "231",
      "998",
      "999",
      "1000",
      "1001",
    ]);
    expect(new Set(forwardSeqs).size).toBe(forwardSeqs.length);
    expect(forwardPages[0]).toContain("99");
    expect(forwardPages[0]).toContain("100");
    expect(forwardPages[1]).toContain("999");
    expect(forwardPages[1]).toContain("1000");

    const websocketUrl = await listen();
    const { socket: senderSocket } = await connectAuth(
      sender.token,
      websocketUrl,
    );
    const { socket: readerSocket } = await connectAuth(
      reader.token,
      websocketUrl,
    );
    try {
      const mailboxFrames = await Promise.all(
        Array.from({ length: 9 }, () =>
          nextFrame(readerSocket, (frame) => frame.type === "message"),
        ),
      );
      expect(mailboxFrames.map((frame) => frame.seq)).toEqual([
        "98",
        "99",
        "100",
        "101",
        "231",
        "998",
        "999",
        "1000",
        "1001",
      ]);

      const forwarded = nextFrame(
        senderSocket,
        (frame) => frame.type === "read",
      );
      sendFrame(readerSocket, {
        type: "read",
        peerId: sender.userId,
        upToSeq: "9999",
      });
      expect((await forwarded).upToSeq).toBe("1001");

      const history = await app.inject({
        method: "GET",
        url: `/history/${reader.userId}?limit=4`,
        headers: { authorization: `Bearer ${sender.token}` },
      });
      expect(history.json().peerReadUpToSeq).toBe("1001");
    } finally {
      senderSocket.close();
      readerSocket.close();
    }
  });

  it("stores monotonic read markers, clamps to real messages, forwards them, and exposes history", async () => {
    const sender = await createAccount();
    const reader = await createAccount();
    const peer = await createAccount();
    const inserted = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'cipher','copy'),($1,$2,$4,'cipher','copy') RETURNING seq::text AS seq`,
      [sender.userId, reader.userId, randomId(), randomId()],
    );
    const url = await listen();
    const { socket: senderSocket } = await connectAuth(sender.token, url);
    const { socket: readerSocket } = await connectAuth(reader.token, url);
    const largest = inserted.rows
      .map((row) => BigInt(row.seq))
      .reduce((a, b) => (a > b ? a : b))
      .toString();
    sendFrame(readerSocket, {
      type: "read",
      peerId: sender.userId,
      upToSeq: "9223372036854775807",
    });
    const forwarded = await nextFrame(
      senderSocket,
      (frame) => frame.type === "read",
    );
    expect(forwarded).toMatchObject({
      type: "read",
      from: reader.userId,
      upToSeq: largest,
    });
    sendFrame(readerSocket, {
      type: "read",
      peerId: sender.userId,
      upToSeq: "1",
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      (frameBuffers.get(senderSocket) ?? []).filter(
        (frame) => frame.type === "read",
      ),
    ).toHaveLength(0);
    const stored = await pool!.query<{ read_up_to_seq: string }>(
      "SELECT read_up_to_seq::text FROM read_markers WHERE reader_id=$1 AND peer_id=$2",
      [reader.userId, sender.userId],
    );
    expect(stored.rows[0]?.read_up_to_seq).toBe(largest);
    const history = await app.inject({
      method: "GET",
      url: `/history/${reader.userId}`,
      headers: { authorization: `Bearer ${sender.token}` },
    });
    expect(history.json().peerReadUpToSeq).toBe(largest);
    sendFrame(readerSocket, {
      type: "read",
      peerId: peer.userId,
      upToSeq: "not-a-number",
    });
    expect(
      await nextFrame(readerSocket, (frame) => frame.type === "error"),
    ).toMatchObject({ code: "invalid_frame" });
    senderSocket.close();
    readerSocket.close();
  });

  it("clamps a read to the selected peer's messages and leaves another pair unchanged", async () => {
    const sender = await createAccount();
    const reader = await createAccount();
    const otherSender = await createAccount();
    const inserted = await pool!.query<{ sender_id: string; seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'cipher','copy'),($4,$2,$5,'cipher','copy')
       RETURNING sender_id, seq::text AS seq`,
      [
        sender.userId,
        reader.userId,
        randomId(),
        otherSender.userId,
        randomId(),
      ],
    );
    const ownSeq = inserted.rows.find(
      (row) => row.sender_id === sender.userId,
    )!.seq;
    const otherSeq = inserted.rows.find(
      (row) => row.sender_id === otherSender.userId,
    )!.seq;
    const url = await listen();
    const { socket: senderSocket } = await connectAuth(sender.token, url);
    const { socket: readerSocket } = await connectAuth(reader.token, url);
    const forwarded = nextFrame(senderSocket, (frame) => frame.type === "read");
    sendFrame(readerSocket, {
      type: "read",
      peerId: sender.userId,
      upToSeq: otherSeq,
    });
    expect((await forwarded).upToSeq).toBe(ownSeq);
    const pairs = await pool!.query<{
      peer_id: string;
      read_up_to_seq: string;
    }>(
      `SELECT peer_id, read_up_to_seq::text FROM read_markers WHERE reader_id=$1`,
      [reader.userId],
    );
    expect(pairs.rows).toEqual([
      { peer_id: sender.userId, read_up_to_seq: ownSeq },
    ]);
    senderSocket.close();
    readerSocket.close();
  });

  it("rejects strict read frames without closing the authenticated socket", async () => {
    const sender = await createAccount();
    const reader = await createAccount();
    const inserted = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'cipher','copy') RETURNING seq::text AS seq`,
      [sender.userId, reader.userId, randomId()],
    );
    const url = await listen();
    const { socket: senderSocket } = await connectAuth(sender.token, url);
    const { socket: readerSocket } = await connectAuth(reader.token, url);
    sendFrame(readerSocket, {
      type: "read",
      peerId: sender.userId,
      upToSeq: inserted.rows[0]!.seq,
      unexpected: true,
    });
    expect(
      await nextFrame(readerSocket, (frame) => frame.type === "error"),
    ).toMatchObject({ code: "invalid_frame" });
    const forwarded = nextFrame(senderSocket, (frame) => frame.type === "read");
    sendFrame(readerSocket, {
      type: "read",
      peerId: sender.userId,
      upToSeq: inserted.rows[0]!.seq,
    });
    expect((await forwarded).upToSeq).toBe(inserted.rows[0]!.seq);
    expect(readerSocket.readyState).toBe(WebSocket.OPEN);
    senderSocket.close();
    readerSocket.close();
  });

  it("silently ignores read frames after the per-user minute limit", async () => {
    const sender = await createAccount();
    const reader = await createAccount();
    const rows = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       SELECT $1,$2,md5(random()::text), 'cipher','copy' FROM generate_series(1,31) RETURNING seq::text AS seq`,
      [sender.userId, reader.userId],
    );
    const url = await listen();
    const { socket: senderSocket } = await connectAuth(sender.token, url);
    const { socket: readerSocket } = await connectAuth(reader.token, url);
    const seqs = rows.rows
      .map((row) => BigInt(row.seq))
      .sort((a, b) => (a < b ? -1 : 1));
    for (let index = 0; index < 30; index++) {
      const seq = seqs[index]!.toString();
      const forwarded = nextFrame(
        senderSocket,
        (frame) => frame.type === "read",
      );
      sendFrame(readerSocket, {
        type: "read",
        peerId: sender.userId,
        upToSeq: seq,
      });
      expect((await forwarded).upToSeq).toBe(seq);
    }
    sendFrame(readerSocket, {
      type: "read",
      peerId: sender.userId,
      upToSeq: seqs[30]!.toString(),
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const stored = await pool!.query<{ read_up_to_seq: string }>(
      "SELECT read_up_to_seq::text FROM read_markers WHERE reader_id=$1 AND peer_id=$2",
      [reader.userId, sender.userId],
    );
    expect(stored.rows[0]?.read_up_to_seq).toBe(seqs[29]!.toString());
    expect(
      (frameBuffers.get(senderSocket) ?? []).filter(
        (frame) => frame.type === "read",
      ),
    ).toHaveLength(0);
    senderSocket.close();
    readerSocket.close();
  });

  it("ignores a valid read marker when there are no messages from that peer", async () => {
    const reader = await createAccount();
    const peer = await createAccount();
    const url = await listen();
    const { socket } = await connectAuth(reader.token, url);
    sendFrame(socket, {
      type: "read",
      peerId: peer.userId,
      upToSeq: "100",
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const marker = await pool!.query(
      "SELECT 1 FROM read_markers WHERE reader_id=$1 AND peer_id=$2",
      [reader.userId, peer.userId],
    );
    expect(marker.rowCount).toBe(0);
    expect(
      (frameBuffers.get(socket) ?? []).some((frame) => frame.type === "error"),
    ).toBe(false);
    socket.close();
  });

  it("validates history route inputs and requires authentication", async () => {
    const id = "ab".repeat(32);
    for (const url of [
      `/history/nope`,
      `/history/${id}?before=x`,
      `/history/${id}?limit=101`,
    ]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { authorization: `Bearer ${"x".repeat(43)}` },
      });
      expect(response.statusCode).toBe(401);
    }
    for (const url of [
      `/history/nope`,
      `/history/${id}?before=x`,
      `/history/${id}?limit=101`,
    ]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { authorization: `Bearer ${(await createAccount()).token}` },
      });
      expect(response.statusCode).toBe(400);
    }
    expect(
      (await app.inject({ method: "GET", url: `/history/${id}?x=1` }))
        .statusCode,
    ).toBe(401);
    const account = await createAccount();
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/conversations/${id}`,
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: "/conversations/not-a-peer",
          headers: { authorization: `Bearer ${account.token}` },
        })
      ).statusCode,
    ).toBe(400);
  });

  it("matches a browser Origin when the configured allowlist ends with a slash", async () => {
    const originalAllowedOrigins = process.env.ALLOWED_ORIGINS;
    process.env.ALLOWED_ORIGINS = "https://site.onrender.com/";
    let originApp: Awaited<ReturnType<typeof buildApp>> | undefined;
    try {
      originApp = await buildApp({ databaseUrl: databaseUrl! });
    } finally {
      if (originalAllowedOrigins === undefined)
        delete process.env.ALLOWED_ORIGINS;
      else process.env.ALLOWED_ORIGINS = originalAllowedOrigins;
    }
    try {
      const response = await originApp!.inject({
        method: "GET",
        url: "/health",
        headers: { origin: "https://site.onrender.com" },
      });
      expect(response.statusCode).toBe(200);
    } finally {
      await originApp?.close();
    }
  });

  it("allows the contacts PUT preflight only from the configured web origin", async () => {
    const allowed = await app.inject({
      method: "OPTIONS",
      url: "/contacts",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-method": "PUT",
        "access-control-request-headers": "authorization,content-type",
      },
    });
    expect(allowed.statusCode).toBe(204);
    expect(allowed.headers["access-control-allow-origin"]).toBe(
      "http://localhost:5173",
    );
    expect(allowed.headers["access-control-allow-methods"]).toContain("PUT");
    const allowedHeaders = String(
      allowed.headers["access-control-allow-headers"],
    )
      .toLowerCase()
      .split(/,\s*/u);
    expect(allowedHeaders).toContain("authorization");
    expect(allowedHeaders).toContain("content-type");

    const denied = await app.inject({
      method: "OPTIONS",
      url: "/contacts",
      headers: {
        origin: "http://evil.example",
        "access-control-request-method": "PUT",
        "access-control-request-headers": "authorization,content-type",
      },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
    expect(denied.headers["access-control-allow-methods"]).toBeUndefined();
    expect(denied.headers["access-control-allow-headers"]).toBeUndefined();
  });

  it("allows requests without Origin and rejects foreign HTTP Origins", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/health" })).json(),
    ).toEqual({ status: "ok" });
    const allowed = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "http://localhost:5173" },
    });
    expect(allowed.statusCode).toBe(200);
    const denied = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://evil.example" },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ error: "origin_forbidden" });
  });

  it("returns an empty profile and requires authentication for all profile routes", async () => {
    const owner = await createAccount();
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/profile",
          headers: { authorization: `Bearer ${owner.token}` },
        })
      ).json(),
    ).toEqual({ version: "0", blob: null });
    for (const [method, url, payload] of [
      ["GET", "/profile", undefined],
      [
        "PUT",
        "/profile",
        { baseVersion: "0", blob: Buffer.alloc(48, 1).toString("base64") },
      ],
      [
        "PUT",
        `/profile/shares/${"a".repeat(64)}`,
        { wrap: Buffer.alloc(73, 2).toString("base64") },
      ],
      ["GET", `/profiles/${"a".repeat(64)}`, undefined],
      ["GET", "/profiles", undefined],
    ] as const) {
      expect((await app.inject({ method, url, payload })).statusCode).toBe(401);
    }
  });

  it("creates and updates the owner's encrypted profile with optimistic versions", async () => {
    const owner = await createAccount();
    const blob1 = Buffer.alloc(48, 1).toString("base64");
    const blob2 = Buffer.alloc(49, 2).toString("base64");
    const put = (baseVersion: string, blob: string) =>
      app.inject({
        method: "PUT",
        url: "/profile",
        headers: { authorization: `Bearer ${owner.token}` },
        payload: { baseVersion, blob },
      });
    expect((await put("0", blob1)).json()).toEqual({ version: "1" });
    expect((await put("1", blob2)).json()).toEqual({ version: "2" });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/profile",
          headers: { authorization: `Bearer ${owner.token}` },
        })
      ).json(),
    ).toEqual({ version: "2", blob: blob2 });
  });

  it("rejects invalid profile blocks and stale versions without changing stored data", async () => {
    const owner = await createAccount();
    const headers = { authorization: `Bearer ${owner.token}` };
    const valid = Buffer.alloc(48, 1).toString("base64");
    await app.inject({
      method: "PUT",
      url: "/profile",
      headers,
      payload: { baseVersion: "0", blob: valid },
    });
    const conflict = await app.inject({
      method: "PUT",
      url: "/profile",
      headers,
      payload: {
        baseVersion: "0",
        blob: Buffer.alloc(48, 2).toString("base64"),
      },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({
      error: "version_conflict",
      version: "1",
      blob: valid,
    });
    for (const payload of [
      { baseVersion: "1", blob: "%" },
      { baseVersion: "1", blob: "A".repeat(2049) },
      { baseVersion: "1", blob: Buffer.alloc(40, 1).toString("base64") },
      { baseVersion: "1", blob: valid, extra: true },
      { baseVersion: "x", blob: valid },
      { baseVersion: "1", blob: "" },
    ])
      expect(
        (await app.inject({ method: "PUT", url: "/profile", headers, payload }))
          .statusCode,
      ).toBe(400);
    expect(
      (await app.inject({ method: "GET", url: "/profile", headers })).json(),
    ).toEqual({ version: "1", blob: valid });
  });

  it("sends profile_updated only to the owner and authorized recipients", async () => {
    const owner = await createAccount();
    const recipient = await createAccount();
    const stranger = await createAccount();
    const url = await listen();
    const ownerSocket = (await connectAuth(owner.token, url)).socket;
    const recipientSocket = (await connectAuth(recipient.token, url)).socket;
    const strangerSocket = (await connectAuth(stranger.token, url)).socket;
    await app.inject({
      method: "PUT",
      url: `/profile/shares/${recipient.userId}`,
      headers: { authorization: `Bearer ${owner.token}` },
      payload: { wrap: Buffer.alloc(73, 2).toString("base64") },
    });
    const ownerFrame = nextFrame(
      ownerSocket,
      (frame) => frame.type === "profile_updated",
    );
    const recipientFrame = nextFrame(
      recipientSocket,
      (frame) => frame.type === "profile_updated",
    );
    const response = await app.inject({
      method: "PUT",
      url: "/profile",
      headers: { authorization: `Bearer ${owner.token}` },
      payload: {
        baseVersion: "0",
        blob: Buffer.alloc(48, 1).toString("base64"),
      },
    });
    expect(response.json()).toEqual({ version: "1" });
    const frame = {
      type: "profile_updated",
      owner: owner.userId,
      version: "1",
    };
    await expect(ownerFrame).resolves.toEqual(frame);
    await expect(recipientFrame).resolves.toEqual(frame);
    expect(Object.keys(frame).sort()).toEqual(["owner", "type", "version"]);
    expect(
      (frameBuffers.get(strangerSocket) ?? []).filter(
        (item) => item.type === "profile_updated",
      ),
    ).toEqual([]);
    ownerSocket.close();
    recipientSocket.close();
    strangerSocket.close();
  });

  it("sends no profile_updated frame on version conflict", async () => {
    const owner = await createAccount();
    const socket = (await connectAuth(owner.token, await listen())).socket;
    const put = (version: string, value: number) =>
      app.inject({
        method: "PUT",
        url: "/profile",
        headers: { authorization: `Bearer ${owner.token}` },
        payload: {
          baseVersion: version,
          blob: Buffer.alloc(48, value).toString("base64"),
        },
      });
    const first = nextFrame(
      socket,
      (frame) => frame.type === "profile_updated",
    );
    await put("0", 1);
    await first;
    expect((await put("0", 2)).statusCode).toBe(409);
    const updated = nextFrame(
      socket,
      (frame) => frame.type === "profile_updated",
    );
    await put("1", 3);
    await expect(updated).resolves.toEqual({
      type: "profile_updated",
      owner: owner.userId,
      version: "2",
    });
    expect(
      (frameBuffers.get(socket) ?? []).filter(
        (frame) => frame.type === "profile_updated",
      ),
    ).toEqual([]);
    socket.close();
  });

  it("creates profile shares once and validates recipient identity and wrap", async () => {
    const owner = await createAccount();
    const peer = await createAccount();
    const headers = { authorization: `Bearer ${owner.token}` };
    const url = `/profile/shares/${peer.userId}`;
    const wrap = Buffer.alloc(73, 2).toString("base64");
    expect(
      (
        await app.inject({ method: "PUT", url, headers, payload: { wrap } })
      ).json(),
    ).toEqual({ created: true });
    expect(
      (
        await app.inject({ method: "PUT", url, headers, payload: { wrap } })
      ).json(),
    ).toEqual({ created: false });
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/profile/shares/${owner.userId}`,
          headers,
          payload: { wrap },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/profile/shares/${"f".repeat(64)}`,
          headers,
          payload: { wrap },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/profile/shares/invalid",
          headers,
          payload: { wrap },
        })
      ).statusCode,
    ).toBe(404);
    for (const bad of [
      "%",
      Buffer.alloc(72, 2).toString("base64"),
      Buffer.alloc(74, 2).toString("base64"),
      "A".repeat(129),
    ])
      expect(
        (
          await app.inject({
            method: "PUT",
            url,
            headers,
            payload: { wrap: bad },
          })
        ).statusCode,
      ).toBe(400);
  });

  it("enforces the per-owner share limit while keeping existing shares idempotent", async () => {
    const limited = await buildApp({
      databaseUrl: databaseUrl!,
      profileSharesLimit: 2,
    });
    try {
      const owner = await createAccount();
      const peers = await Promise.all([
        createAccount(),
        createAccount(),
        createAccount(),
      ]);
      const headers = { authorization: `Bearer ${owner.token}` };
      const wrap = Buffer.alloc(73, 2).toString("base64");
      for (const peer of peers.slice(0, 2))
        expect(
          (
            await limited.inject({
              method: "PUT",
              url: `/profile/shares/${peer.userId}`,
              headers,
              payload: { wrap },
            })
          ).statusCode,
        ).toBe(200);
      expect(
        (
          await limited.inject({
            method: "PUT",
            url: `/profile/shares/${peers[2]!.userId}`,
            headers,
            payload: { wrap },
          })
        ).json(),
      ).toEqual({ error: "share_limit" });
      expect(
        (
          await limited.inject({
            method: "PUT",
            url: `/profile/shares/${peers[0]!.userId}`,
            headers,
            payload: { wrap },
          })
        ).json(),
      ).toEqual({ created: false });
    } finally {
      await limited.close();
    }
  });

  it("notifies a recipient when a profile share is created, but not on repeat", async () => {
    const owner = await createAccount();
    const recipient = await createAccount();
    const socket = (await connectAuth(recipient.token, await listen())).socket;
    const headers = { authorization: `Bearer ${owner.token}` };
    const wrap = Buffer.alloc(73, 2).toString("base64");
    await app.inject({
      method: "PUT",
      url: "/profile",
      headers,
      payload: {
        baseVersion: "0",
        blob: Buffer.alloc(48, 1).toString("base64"),
      },
    });
    const first = nextFrame(
      socket,
      (frame) => frame.type === "profile_updated",
    );
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/profile/shares/${recipient.userId}`,
          headers,
          payload: { wrap },
        })
      ).json(),
    ).toEqual({ created: true });
    await expect(first).resolves.toEqual({
      type: "profile_updated",
      owner: owner.userId,
      version: "1",
    });
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/profile/shares/${recipient.userId}`,
          headers,
          payload: { wrap },
        })
      ).json(),
    ).toEqual({ created: false });
    expect(
      (frameBuffers.get(socket) ?? []).filter(
        (frame) => frame.type === "profile_updated",
      ),
    ).toHaveLength(0);
    socket.close();
  });

  it("notifies a new recipient on the first profile write when no profile existed at share time", async () => {
    const owner = await createAccount();
    const recipient = await createAccount();
    const socket = (await connectAuth(recipient.token, await listen())).socket;
    const headers = { authorization: `Bearer ${owner.token}` };
    await app.inject({
      method: "PUT",
      url: `/profile/shares/${recipient.userId}`,
      headers,
      payload: { wrap: Buffer.alloc(73, 2).toString("base64") },
    });
    expect(
      (frameBuffers.get(socket) ?? []).filter(
        (frame) => frame.type === "profile_updated",
      ),
    ).toHaveLength(0);
    const signal = nextFrame(
      socket,
      (frame) => frame.type === "profile_updated",
    );
    await app.inject({
      method: "PUT",
      url: "/profile",
      headers,
      payload: {
        baseVersion: "0",
        blob: Buffer.alloc(48, 1).toString("base64"),
      },
    });
    await expect(signal).resolves.toEqual({
      type: "profile_updated",
      owner: owner.userId,
      version: "1",
    });
    socket.close();
  });

  it("returns a shared profile only to its recipient and hides absent data uniformly", async () => {
    const owner = await createAccount();
    const recipient = await createAccount();
    const outsider = await createAccount();
    const wrap = Buffer.alloc(73, 2).toString("base64");
    const get = (token: string, id: string) =>
      app.inject({
        method: "GET",
        url: `/profiles/${id}`,
        headers: { authorization: `Bearer ${token}` },
      });
    const noShare = await get(outsider.token, owner.userId);
    await app.inject({
      method: "PUT",
      url: `/profile/shares/${recipient.userId}`,
      headers: { authorization: `Bearer ${owner.token}` },
      payload: { wrap },
    });
    const noProfile = await get(recipient.token, owner.userId);
    expect(noProfile.statusCode).toBe(404);
    expect(noProfile.json()).toEqual(noShare.json());
    expect((await get(recipient.token, owner.userId)).statusCode).toBe(404);
    await app.inject({
      method: "PUT",
      url: "/profile",
      headers: { authorization: `Bearer ${owner.token}` },
      payload: {
        baseVersion: "0",
        blob: Buffer.alloc(48, 1).toString("base64"),
      },
    });
    const profile = await get(recipient.token, owner.userId);
    expect(profile.statusCode).toBe(200);
    expect(Object.keys(profile.json()).sort()).toEqual([
      "blob",
      "ownerId",
      "version",
      "wrap",
    ]);
    expect((await get(recipient.token, recipient.userId)).statusCode).toBe(404);
    expect((await get(recipient.token, "invalid")).statusCode).toBe(404);
    expect((await get(outsider.token, owner.userId)).statusCode).toBe(404);
  });

  it("isolates a profile share from a different recipient in detail and list routes", async () => {
    const owner = await createAccount();
    const recipient = await createAccount();
    const other = await createAccount();
    const headers = { authorization: `Bearer ${owner.token}` };
    await app.inject({
      method: "PUT",
      url: `/profile/shares/${recipient.userId}`,
      headers,
      payload: { wrap: Buffer.alloc(73, 2).toString("base64") },
    });
    await app.inject({
      method: "PUT",
      url: "/profile",
      headers,
      payload: {
        baseVersion: "0",
        blob: Buffer.alloc(48, 1).toString("base64"),
      },
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/profiles/${owner.userId}`,
          headers: { authorization: `Bearer ${other.token}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/profiles",
          headers: { authorization: `Bearer ${other.token}` },
        })
      ).json().items,
    ).toEqual([]);
  });

  it("lists only shared profiles in owner order and paginates without gaps", async () => {
    const reader = await createAccount();
    const headers = { authorization: `Bearer ${reader.token}` };
    const wrap = Buffer.alloc(73, 2).toString("base64");
    const owners = await Promise.all([
      createAccount(),
      createAccount(),
      createAccount(),
    ]);
    const pending = await createAccount();
    const unshared = await createAccount();
    for (const owner of [...owners, pending])
      await app.inject({
        method: "PUT",
        url: `/profile/shares/${reader.userId}`,
        headers: { authorization: `Bearer ${owner.token}` },
        payload: { wrap },
      });
    for (const owner of [...owners, unshared])
      await app.inject({
        method: "PUT",
        url: "/profile",
        headers: { authorization: `Bearer ${owner.token}` },
        payload: {
          baseVersion: "0",
          blob: Buffer.alloc(48, 1).toString("base64"),
        },
      });
    let after: string | null = null;
    const seen: string[] = [];
    do {
      const response: Awaited<ReturnType<typeof app.inject>> = await app.inject(
        {
          method: "GET",
          url: `/profiles?limit=1${after ? `&after=${after}` : ""}`,
          headers,
        },
      );
      const body = response.json() as {
        items: { ownerId: string }[];
        nextAfter: string | null;
      };
      seen.push(...body.items.map((item) => item.ownerId));
      after = body.nextAfter;
    } while (after);
    expect(seen).toEqual(owners.map((owner) => owner.userId).sort());
    for (const query of [
      "?limit=0",
      "?limit=101",
      "?limit=x",
      "?after=bad",
      "?extra=1",
    ])
      expect(
        (await app.inject({ method: "GET", url: `/profiles${query}`, headers }))
          .statusCode,
      ).toBe(400);
  });

  it("shows the latest shared profile version and ciphertext in detail reads", async () => {
    const owner = await createAccount();
    const reader = await createAccount();
    const headers = { authorization: `Bearer ${owner.token}` };
    await app.inject({
      method: "PUT",
      url: `/profile/shares/${reader.userId}`,
      headers,
      payload: { wrap: Buffer.alloc(73, 2).toString("base64") },
    });
    const blob = Buffer.alloc(49, 3).toString("base64");
    await app.inject({
      method: "PUT",
      url: "/profile",
      headers,
      payload: {
        baseVersion: "0",
        blob: Buffer.alloc(48, 1).toString("base64"),
      },
    });
    await app.inject({
      method: "PUT",
      url: "/profile",
      headers,
      payload: { baseVersion: "1", blob },
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/profiles/${owner.userId}`,
          headers: { authorization: `Bearer ${reader.token}` },
        })
      ).json(),
    ).toMatchObject({ version: "2", blob });
  });

  it("enforces profile table checks and cascades profile and share deletion", async () => {
    const owner = await createAccount();
    const recipient = await createAccount();
    await expect(
      pool!.query(
        "INSERT INTO profile_shares(owner_id,recipient_id,wrap) VALUES($1,$1,$2)",
        [owner.userId, Buffer.alloc(73, 2).toString("base64")],
      ),
    ).rejects.toThrow();
    await expect(
      pool!.query(
        "INSERT INTO profiles(user_id,version,blob) VALUES($1,1,$2)",
        [owner.userId, "x".repeat(2049)],
      ),
    ).rejects.toThrow();
    await pool!.query(
      "INSERT INTO profiles(user_id,version,blob) VALUES($1,1,$2)",
      [owner.userId, Buffer.alloc(48, 1).toString("base64")],
    );
    await pool!.query(
      "INSERT INTO profile_shares(owner_id,recipient_id,wrap) VALUES($1,$2,$3)",
      [owner.userId, recipient.userId, Buffer.alloc(73, 2).toString("base64")],
    );
    await pool!.query("DELETE FROM users WHERE id=$1", [owner.userId]);
    expect(
      (
        await pool!.query("SELECT 1 FROM profiles WHERE user_id=$1", [
          owner.userId,
        ])
      ).rowCount,
    ).toBe(0);
    expect(
      (
        await pool!.query("SELECT 1 FROM profile_shares WHERE owner_id=$1", [
          owner.userId,
        ])
      ).rowCount,
    ).toBe(0);
    const owner2 = await createAccount();
    await pool!.query(
      "INSERT INTO profile_shares(owner_id,recipient_id,wrap) VALUES($1,$2,$3)",
      [owner2.userId, recipient.userId, Buffer.alloc(73, 2).toString("base64")],
    );
    await pool!.query("DELETE FROM users WHERE id=$1", [recipient.userId]);
    expect(
      (
        await pool!.query(
          "SELECT 1 FROM profile_shares WHERE recipient_id=$1",
          [recipient.userId],
        )
      ).rowCount,
    ).toBe(0);
  });

  it("stores contacts with optimistic locking, atomic conflicts, and user isolation", async () => {
    const a = await createAccount();
    const b = await createAccount();
    const headers = { authorization: `Bearer ${a.token}` };
    expect(
      (await app.inject({ method: "GET", url: "/contacts", headers })).json(),
    ).toEqual({ version: "0", blob: null });
    const put = (baseVersion: string, blob: string, token = a.token) =>
      app.inject({
        method: "PUT",
        url: "/contacts",
        headers: { authorization: `Bearer ${token}` },
        payload: { baseVersion, blob },
      });
    expect((await put("1", "YQ==")).statusCode).toBe(409);
    const concurrent = await Promise.all([put("0", "YQ=="), put("0", "Yg==")]);
    expect(concurrent.map((response) => response.statusCode).sort()).toEqual([
      200, 409,
    ]);
    const winner = concurrent.find((response) => response.statusCode === 200)!;
    expect(winner.json()).toEqual({ version: "1" });
    expect((await put("0", "Yw==")).json().error).toBe("version_conflict");
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/contacts",
          headers: { authorization: `Bearer ${b.token}` },
        })
      ).json(),
    ).toEqual({ version: "0", blob: null });
    expect((await put("1", "%")).statusCode).toBe(400);
    expect(
      (await put("1", Buffer.alloc(256 * 1024 + 1).toString("base64")))
        .statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: "GET", url: "/contacts" })).statusCode,
    ).toBe(401);
  });

  it("sends only the new contacts version to the owner's socket after a successful PUT", async () => {
    const owner = await createAccount();
    const socket = (await connectAuth(owner.token, await listen())).socket;
    const framePromise = nextFrame(
      socket,
      (frame) => frame.type === "contacts_updated",
    );
    const response = await app.inject({
      method: "PUT",
      url: "/contacts",
      headers: { authorization: `Bearer ${owner.token}` },
      payload: { baseVersion: "0", blob: "YQ==" },
    });
    expect(response.json()).toEqual({ version: "1" });
    const frame = await framePromise;
    expect(frame).toEqual({ type: "contacts_updated", version: "1" });
    expect(Object.keys(frame).sort()).toEqual(["type", "version"]);
  });

  it("does not send contact updates to another user's socket", async () => {
    const owner = await createAccount();
    const other = await createAccount();
    const url = await listen();
    const ownerSocket = (await connectAuth(owner.token, url)).socket;
    const otherSocket = (await connectAuth(other.token, url)).socket;
    const ownerFrame = nextFrame(
      ownerSocket,
      (frame) => frame.type === "contacts_updated",
    );
    const response = await app.inject({
      method: "PUT",
      url: "/contacts",
      headers: { authorization: `Bearer ${owner.token}` },
      payload: { baseVersion: "0", blob: "YQ==" },
    });
    expect(response.statusCode).toBe(200);
    await expect(ownerFrame).resolves.toEqual({
      type: "contacts_updated",
      version: "1",
    });
    expect(
      (frameBuffers.get(otherSocket) ?? []).filter(
        (frame) => frame.type === "contacts_updated",
      ),
    ).toEqual([]);
  });

  it("sends no contact update for a version conflict", async () => {
    const owner = await createAccount();
    const socket = (await connectAuth(owner.token, await listen())).socket;
    const put = (baseVersion: string, blob: string) =>
      app.inject({
        method: "PUT",
        url: "/contacts",
        headers: { authorization: `Bearer ${owner.token}` },
        payload: { baseVersion, blob },
      });
    const firstFrame = nextFrame(
      socket,
      (frame) => frame.type === "contacts_updated",
    );
    expect((await put("0", "YQ==")).statusCode).toBe(200);
    await expect(firstFrame).resolves.toEqual({
      type: "contacts_updated",
      version: "1",
    });
    const conflict = await put("0", "Yg==");
    expect(conflict.statusCode).toBe(409);
    const successFrame = nextFrame(
      socket,
      (frame) => frame.type === "contacts_updated",
    );
    expect((await put("1", "Yw==")).statusCode).toBe(200);
    await expect(successFrame).resolves.toEqual({
      type: "contacts_updated",
      version: "2",
    });
    expect(
      (frameBuffers.get(socket) ?? []).filter(
        (frame) => frame.type === "contacts_updated",
      ),
    ).toEqual([]);
  });

  it("serves WebSocket messages as decryptable sender history and recipient ciphertext", async () => {
    const sender = await createAccount();
    const recipient = await createAccount();
    const clientMsgId = randomId();
    const replayId = newReplayMessageId();
    const sentAt = 1_700_000_000_000;
    const text = "Сквозное сообщение 🚀";
    const ciphertext = encryptTextMessage({
      senderEncryptionPrivateKey: sender.keys.encryption.privateKey,
      recipientEncryptionPublicKey: recipient.keys.encryption.publicKey,
      senderId: sender.userId,
      recipientId: recipient.userId,
      text,
      sentAt,
      messageId: replayId,
    });
    const senderCopy = encryptHistoryEntry({
      historyKey: sender.keys.historyKey,
      clientMsgId,
      peerId: recipient.userId,
      senderId: sender.userId,
      messageId: replayId,
      text,
      sentAt,
    });
    const url = await listen();
    const socket = (await connectAuth(sender.token, url)).socket;
    const sent = nextFrame(socket, (frame) => frame.type === "sent");
    sendFrame(socket, {
      type: "send",
      clientMsgId,
      to: recipient.userId,
      ciphertext,
      senderCopy,
    });
    await sent;
    const out = await app.inject({
      method: "GET",
      url: `/history/${recipient.userId}`,
      headers: { authorization: `Bearer ${sender.token}` },
    });
    const incoming = await app.inject({
      method: "GET",
      url: `/history/${sender.userId}`,
      headers: { authorization: `Bearer ${recipient.token}` },
    });
    const senderMessage = out.json().messages[0] as {
      payload: string;
      clientMsgId: string;
    };
    const recipientMessage = incoming.json().messages[0] as { payload: string };
    expect(
      decryptHistoryEntry({
        historyKey: sender.keys.historyKey,
        clientMsgId: senderMessage.clientMsgId,
        peerId: recipient.userId,
        senderId: sender.userId,
        entry: senderMessage.payload,
      }),
    ).toMatchObject({ v: 2, id: replayId, type: "text", text, sentAt });
    expect(
      decryptTextMessage({
        recipientEncryptionPrivateKey: recipient.keys.encryption.privateKey,
        senderEncryptionPublicKey: sender.keys.encryption.publicKey,
        senderId: sender.userId,
        recipientId: recipient.userId,
        ciphertext: recipientMessage.payload,
      }),
    ).toMatchObject({ v: 2, id: replayId, type: "text", text, sentAt });
    socket.close();
  });

  it("sends a new own_message only to the sender's other device", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const url = await listen();
    const first = (await connectAuth(alice.token, url)).socket;
    const second = (await connectAuth(alice.token, url)).socket;
    const firstSent = nextFrame(first, (frame) => frame.type === "sent");
    const secondSent = nextFrame(second, (frame) => frame.type === "sent");
    const ownMessage = nextFrame(
      second,
      (frame) => frame.type === "own_message",
    );
    const recipient = (await connectAuth(bob.token, url)).socket;
    const received = nextFrame(recipient, (frame) => frame.type === "message");
    const frame = {
      ...payload(bob.userId),
      senderCopy: Buffer.from("encrypted sender copy").toString("base64"),
    };

    sendFrame(first, frame);
    const [sent, , own, message] = await Promise.all([
      firstSent,
      secondSent,
      ownMessage,
      received,
    ]);

    expect(own).toEqual({
      type: "own_message",
      id: sent.id,
      to: bob.userId,
      clientMsgId: frame.clientMsgId,
      senderCopy: frame.senderCopy,
      createdAt: sent.createdAt,
      seq: sent.seq,
    });
    expect(message).toMatchObject({
      type: "message",
      id: sent.id,
      from: alice.userId,
      ciphertext: frame.ciphertext,
      seq: sent.seq,
    });
    expect(
      (frameBuffers.get(first) ?? []).some(
        (receivedFrame) => receivedFrame.type === "own_message",
      ),
    ).toBe(false);
    first.close();
    second.close();
    recipient.close();
  });

  it("does not broadcast own_message when a clientMsgId is retried", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const url = await listen();
    const first = (await connectAuth(alice.token, url)).socket;
    const second = (await connectAuth(alice.token, url)).socket;
    const recipient = (await connectAuth(bob.token, url)).socket;
    const frame = payload(bob.userId);
    const firstSent = nextFrame(first, (value) => value.type === "sent");
    const secondSent = nextFrame(second, (value) => value.type === "sent");
    const firstOwn = nextFrame(second, (value) => value.type === "own_message");
    sendFrame(first, frame);
    await Promise.all([firstSent, secondSent, firstOwn]);

    const retryFirstSent = nextFrame(
      first,
      (value) =>
        value.type === "sent" && value.clientMsgId === frame.clientMsgId,
    );
    const retrySecondSent = nextFrame(
      second,
      (value) =>
        value.type === "sent" && value.clientMsgId === frame.clientMsgId,
    );
    sendFrame(first, frame);
    await Promise.all([retryFirstSent, retrySecondSent]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      (frameBuffers.get(second) ?? []).some(
        (value) => value.type === "own_message",
      ),
    ).toBe(false);
    first.close();
    second.close();
    recipient.close();
  });

  it("does not send own_message for a message to yourself", async () => {
    const alice = await createAccount();
    const url = await listen();
    const first = (await connectAuth(alice.token, url)).socket;
    const second = (await connectAuth(alice.token, url)).socket;
    const firstSent = nextFrame(first, (frame) => frame.type === "sent");
    const secondSent = nextFrame(second, (frame) => frame.type === "sent");
    const firstMessage = nextFrame(first, (frame) => frame.type === "message");
    const secondMessage = nextFrame(
      second,
      (frame) => frame.type === "message",
    );
    sendFrame(first, payload(alice.userId));

    await Promise.all([firstSent, secondSent, firstMessage, secondMessage]);
    expect(
      [
        ...(frameBuffers.get(first) ?? []),
        ...(frameBuffers.get(second) ?? []),
      ].filter((frame) => frame.type === "own_message"),
    ).toEqual([]);
    first.close();
    second.close();
  });

  it("keeps own_message private from other users while delivering to the recipient", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const charlie = await createAccount();
    const url = await listen();
    const sender = (await connectAuth(alice.token, url)).socket;
    const recipient = (await connectAuth(bob.token, url)).socket;
    const outsider = (await connectAuth(charlie.token, url)).socket;
    const sent = nextFrame(sender, (frame) => frame.type === "sent");
    const received = nextFrame(recipient, (frame) => frame.type === "message");
    sendFrame(sender, payload(bob.userId));
    const [sentFrame, message] = await Promise.all([sent, received]);
    expect(message).toMatchObject({
      type: "message",
      id: sentFrame.id,
      from: alice.userId,
    });
    expect(
      (frameBuffers.get(outsider) ?? []).some(
        (frame) => frame.type === "own_message",
      ),
    ).toBe(false);
    sender.close();
    recipient.close();
    outsider.close();
  });

  it("delivers a note to yourself with sent and message frames and ignores a repeated clientMsgId", async () => {
    const alice = await createAccount();
    const clientMsgId = randomId();
    const replayId = newReplayMessageId();
    const sentAt = 1_700_000_000_000;
    const text = "Заметка себе 🗒";
    const ciphertext = encryptTextMessage({
      senderEncryptionPrivateKey: alice.keys.encryption.privateKey,
      recipientEncryptionPublicKey: alice.keys.encryption.publicKey,
      senderId: alice.userId,
      recipientId: alice.userId,
      text,
      sentAt,
      messageId: replayId,
    });
    const senderCopy = encryptHistoryEntry({
      historyKey: alice.keys.historyKey,
      clientMsgId,
      peerId: alice.userId,
      senderId: alice.userId,
      messageId: replayId,
      text,
      sentAt,
    });
    const url = await listen();
    const socket = (await connectAuth(alice.token, url)).socket;
    const sent = nextFrame(socket, (frame) => frame.type === "sent");
    const message = nextFrame(socket, (frame) => frame.type === "message");
    sendFrame(socket, {
      type: "send",
      clientMsgId,
      to: alice.userId,
      ciphertext,
      senderCopy,
    });
    const [sentFrame, messageFrame] = await Promise.all([sent, message]);
    expect(sentFrame.clientMsgId).toBe(clientMsgId);
    expect(messageFrame).toMatchObject({
      type: "message",
      from: alice.userId,
      id: sentFrame.id,
      seq: sentFrame.seq,
    });
    expect(
      decryptTextMessage({
        recipientEncryptionPrivateKey: alice.keys.encryption.privateKey,
        senderEncryptionPublicKey: alice.keys.encryption.publicKey,
        senderId: alice.userId,
        recipientId: alice.userId,
        ciphertext: messageFrame.ciphertext as string,
      }),
    ).toMatchObject({ v: 2, id: replayId, type: "text", text, sentAt });

    const repeated = nextFrame(
      socket,
      (frame) => frame.type === "sent" && frame.clientMsgId === clientMsgId,
    );
    sendFrame(socket, {
      type: "send",
      clientMsgId,
      to: alice.userId,
      ciphertext,
      senderCopy,
    });
    expect((await repeated).id).toBe(sentFrame.id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      (frameBuffers.get(socket) ?? []).filter(
        (frame) => frame.type === "message",
      ),
    ).toEqual([]);
    const rows = await pool!.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM messages WHERE sender_id=$1 AND recipient_id=$1",
      [alice.userId],
    );
    expect(rows.rows[0]!.count).toBe("1");
    socket.close();
  });

  it("returns a note to yourself once with direction out in history", async () => {
    const alice = await createAccount();
    const clientMsgId = randomId();
    const ciphertext = Buffer.from("self-cipher").toString("base64");
    const senderCopy = Buffer.from("self-copy").toString("base64");
    const url = await listen();
    const socket = (await connectAuth(alice.token, url)).socket;
    const sent = nextFrame(socket, (frame) => frame.type === "sent");
    sendFrame(socket, {
      type: "send",
      clientMsgId,
      to: alice.userId,
      ciphertext,
      senderCopy,
    });
    const sentFrame = await sent;
    const history = await app.inject({
      method: "GET",
      url: `/history/${alice.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(history.json().messages).toHaveLength(1);
    expect(history.json()).toMatchObject({
      hasMore: false,
      peerReadUpToSeq: null,
      messages: [
        {
          seq: sentFrame.seq,
          direction: "out",
          clientMsgId,
          payload: senderCopy,
        },
      ],
    });
    socket.close();
  });

  it("lists the saved chat with your own ID once and clears it through the usual route", async () => {
    const alice = await createAccount();
    const inserted = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$1,$2,'self-1','self-copy-1'),($1,$1,$3,'self-2','self-copy-2')
       RETURNING seq::text AS seq`,
      [alice.userId, randomId(), randomId()],
    );
    const conversations = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(conversations.json().conversations).toHaveLength(1);
    expect(conversations.json().conversations[0].peerId).toBe(alice.userId);
    const clear = await app.inject({
      method: "DELETE",
      url: `/conversations/${alice.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(clear.statusCode).toBe(200);
    expect(clear.json()).toEqual({
      clearedBeforeSeq: inserted.rows[1]!.seq,
    });
    const afterClear = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(afterClear.json().conversations).toHaveLength(1);
    expect(afterClear.json().conversations[0]).toMatchObject({
      peerId: alice.userId,
      cleared: true,
      lastSeq: inserted.rows[1]!.seq,
      lastChangeSeq: "0",
    });
    const history = await app.inject({
      method: "GET",
      url: `/history/${alice.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(history.json().messages).toEqual([]);
  });

  it("does not report presence for your own ID", async () => {
    const alice = await createAccount();
    const url = await listen();
    const socket = (await connectAuth(alice.token, url)).socket;
    const presence = nextFrame(socket, (frame) => frame.type === "presence");
    sendFrame(socket, {
      type: "presence_subscribe",
      peerIds: [alice.userId],
    });
    expect((await presence).presences).toEqual([
      { peerId: alice.userId, online: false, lastSeenAt: null },
    ]);
    socket.close();
  });
  it("applies migration 008 with deletion columns, change sequence, and index", async () => {
    const schema = `message_changes_${randomBytes(5).toString("hex")}`;
    const client = await pool!.connect();
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET search_path TO ${schema}`);
      for (const name of [
        "001_initial.sql",
        "002_messages.sql",
        "003_message_sequence.sql",
        "004_history_contacts.sql",
        "005_read_markers.sql",
        "006_presence.sql",
        "007_conversation_clears.sql",
      ]) {
        await client.query(
          await readFile(
            join(import.meta.dirname, "..", "migrations", name),
            "utf8",
          ),
        );
      }
      const author = "ef".repeat(32);
      await client.query(
        `INSERT INTO users(id,encryption_public_key,key_binding_signature) VALUES($1,$1,$1)`,
        [author],
      );
      await client.query(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$1,$2,'YQ==','Yg==')`,
        [author, randomId()],
      );
      await client.query(
        await readFile(
          join(
            import.meta.dirname,
            "..",
            "migrations",
            "008_message_changes.sql",
          ),
          "utf8",
        ),
      );
      const columns = await client.query<{
        column_name: string;
        is_nullable: string;
        data_type: string;
      }>(
        `SELECT column_name, is_nullable, data_type FROM information_schema.columns
         WHERE table_schema=$1 AND table_name='messages'
           AND column_name IN ('deleted_at','change_seq') ORDER BY column_name`,
        [schema],
      );
      expect(columns.rows).toEqual([
        { column_name: "change_seq", is_nullable: "YES", data_type: "bigint" },
        {
          column_name: "deleted_at",
          is_nullable: "YES",
          data_type: "timestamp with time zone",
        },
      ]);
      expect(
        (
          await client.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM information_schema.sequences
             WHERE sequence_schema=$1 AND sequence_name='messages_change_seq'`,
            [schema],
          )
        ).rows[0]?.count,
      ).toBe(1);
      expect(
        (
          await client.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM pg_indexes
             WHERE schemaname=$1 AND indexname='messages_change_seq_idx'`,
            [schema],
          )
        ).rows[0]?.count,
      ).toBe(1);
      expect(
        (
          await client.query<{ total: number; changed: number }>(
            `SELECT count(*)::int AS total, count(change_seq)::int AS changed FROM messages`,
          )
        ).rows[0],
      ).toEqual({ total: 1, changed: 0 });
      expect(
        (
          await client.query<{ value: string }>(
            `SELECT nextval('messages_change_seq')::text AS value`,
          )
        ).rows[0]?.value,
      ).toBe("1");
    } finally {
      await client.query("SET search_path TO public");
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      client.release();
    }
  });

  it("erases the author's own message content and keeps the row identity", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{
      id: string;
      seq: string;
      created_at: Date;
    }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==')
       RETURNING id, seq::text AS seq, created_at`,
      [alice.userId, bob.userId, randomId()],
    );
    const before = inserted.rows[0]!;
    const response = await app.inject({
      method: "DELETE",
      url: `/messages/${before.id}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe("");
    const row = (
      await pool!.query<{
        ciphertext: string;
        sender_copy: string;
        deleted_at: Date | null;
        change_seq: string | null;
        seq: string;
        created_at: Date;
      }>(
        `SELECT ciphertext, sender_copy, deleted_at, change_seq::text AS change_seq,
                seq::text AS seq, created_at
         FROM messages WHERE id=$1`,
        [before.id],
      )
    ).rows[0]!;
    expect(row.ciphertext).toBe("");
    expect(row.sender_copy).toBe("");
    expect(row.deleted_at).not.toBeNull();
    expect(BigInt(row.change_seq!)).toBeGreaterThan(0n);
    expect(row.seq).toBe(before.seq);
    expect(row.created_at.toISOString()).toBe(before.created_at.toISOString());
  });

  it("keeps a repeated deletion idempotent without a new change number", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'YQ==','Yg==') RETURNING id`,
      [alice.userId, bob.userId, randomId()],
    );
    const id = inserted.rows[0]!.id;
    const url = `/messages/${id}`;
    const headers = { authorization: `Bearer ${alice.token}` };
    expect(
      (await app.inject({ method: "DELETE", url, headers })).statusCode,
    ).toBe(204);
    const readState = async () =>
      (
        await pool!.query<{ change_seq: string; deleted_at: Date }>(
          "SELECT change_seq::text AS change_seq, deleted_at FROM messages WHERE id=$1",
          [id],
        )
      ).rows[0]!;
    const first = await readState();
    expect(
      (await app.inject({ method: "DELETE", url, headers })).statusCode,
    ).toBe(204);
    const second = await readState();
    expect(second.change_seq).toBe(first.change_seq);
    expect(second.deleted_at.toISOString()).toBe(
      first.deleted_at.toISOString(),
    );
  });

  it("broadcasts message_deleted to the recipient and the author's other devices", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string; seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'YQ==','Yg==') RETURNING id, seq::text AS seq`,
      [alice.userId, bob.userId, randomId()],
    );
    const message = inserted.rows[0]!;
    const url = await listen();
    const first = (await connectAuth(alice.token, url)).socket;
    const second = (await connectAuth(alice.token, url)).socket;
    const peer = (await connectAuth(bob.token, url)).socket;
    const firstDeleted = nextFrame(
      first,
      (frame) => frame.type === "message_deleted",
    );
    const secondDeleted = nextFrame(
      second,
      (frame) => frame.type === "message_deleted",
    );
    const peerDeleted = nextFrame(
      peer,
      (frame) => frame.type === "message_deleted",
    );
    const response = await app.inject({
      method: "DELETE",
      url: `/messages/${message.id}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(response.statusCode).toBe(204);
    const frames = await Promise.all([
      firstDeleted,
      secondDeleted,
      peerDeleted,
    ]);
    for (const frame of frames) {
      expect(frame).toMatchObject({
        type: "message_deleted",
        id: message.id,
        from: alice.userId,
        to: bob.userId,
        seq: message.seq,
      });
      expect(BigInt(String(frame.changeSeq))).toBeGreaterThan(0n);
    }
    first.close();
    second.close();
    peer.close();
  });

  it("sends a single message_deleted frame when the author is the recipient", async () => {
    const alice = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$1,$2,'YQ==','Yg==') RETURNING id`,
      [alice.userId, randomId()],
    );
    const note = inserted.rows[0]!;
    const url = await listen();
    const socket = (await connectAuth(alice.token, url)).socket;
    const deleted = nextFrame(
      socket,
      (frame) => frame.type === "message_deleted",
    );
    const response = await app.inject({
      method: "DELETE",
      url: `/messages/${note.id}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(response.statusCode).toBe(204);
    expect(await deleted).toMatchObject({
      type: "message_deleted",
      id: note.id,
      from: alice.userId,
      to: alice.userId,
    });
    const markerMsgId = randomId();
    const sent = nextFrame(
      socket,
      (frame) => frame.type === "sent" && frame.clientMsgId === markerMsgId,
    );
    sendFrame(socket, payload(alice.userId, markerMsgId));
    await sent;
    expect(
      (frameBuffers.get(socket) ?? []).filter(
        (frame) => frame.type === "message_deleted" && frame.id === note.id,
      ),
    ).toHaveLength(0);
    socket.close();
  });

  it("returns 404 for another user's or an unknown message and leaves it intact", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
      [alice.userId, bob.userId, randomId()],
    );
    const id = inserted.rows[0]!.id;
    const headers = { authorization: `Bearer ${bob.token}` };
    const foreign = await app.inject({
      method: "DELETE",
      url: `/messages/${id}`,
      headers,
    });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toEqual({ error: "not_found" });
    const unknown = await app.inject({
      method: "DELETE",
      url: `/messages/${randomUUID()}`,
      headers,
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toEqual({ error: "not_found" });
    expect(
      (
        await pool!.query(
          `SELECT ciphertext, sender_copy, deleted_at, change_seq FROM messages WHERE id=$1`,
          [id],
        )
      ).rows[0],
    ).toEqual({
      ciphertext: "Y2lwaGVy",
      sender_copy: "Y29weQ==",
      deleted_at: null,
      change_seq: null,
    });
  });

  it("rejects malformed message ids and unauthenticated deletions", async () => {
    const alice = await createAccount();
    const malformed = await app.inject({
      method: "DELETE",
      url: "/messages/not-a-uuid",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toEqual({ error: "invalid_request" });
    const unauthorized = await app.inject({
      method: "DELETE",
      url: `/messages/${randomUUID()}`,
    });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.json()).toEqual({ error: "unauthorized" });
  });

  it("serves erased history with an empty payload, a deleted flag, and a change number", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ=='),($2,$1,$4,'aW4=','aW4tY29weQ==')
       RETURNING id`,
      [alice.userId, bob.userId, randomId(), randomId()],
    );
    const erasedId = inserted.rows[0]!.id;
    const response = await app.inject({
      method: "DELETE",
      url: `/messages/${erasedId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(response.statusCode).toBe(204);
    const change = (
      await pool!.query<{ change_seq: string }>(
        "SELECT change_seq::text AS change_seq FROM messages WHERE id=$1",
        [erasedId],
      )
    ).rows[0]!.change_seq;
    const authorHistory = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    const peerHistory = await app.inject({
      method: "GET",
      url: `/history/${alice.userId}`,
      headers: { authorization: `Bearer ${bob.token}` },
    });
    const authorMessages = authorHistory.json().messages as Array<{
      id: string;
      payload: string;
      changeSeq: string | null;
      deleted: boolean;
    }>;
    const peerMessages = peerHistory.json().messages as Array<{
      id: string;
      payload: string;
      changeSeq: string | null;
      deleted: boolean;
    }>;
    expect(authorMessages).toHaveLength(2);
    expect(peerMessages).toHaveLength(2);
    expect(authorMessages.find((message) => message.id === erasedId)).toEqual({
      id: erasedId,
      seq: expect.any(String),
      direction: "out",
      clientMsgId: expect.any(String),
      payload: "",
      createdAt: expect.any(String),
      deliveredAt: null,
      changeSeq: change,
      deleted: true,
      hidden: false,
    });
    expect(
      peerMessages.find((message) => message.id === erasedId),
    ).toMatchObject({ payload: "", changeSeq: change, deleted: true });
    const intact = authorMessages.find((message) => message.id !== erasedId)!;
    expect(intact).toMatchObject({ changeSeq: null, deleted: false });
    expect(intact.payload).not.toBe("");
  });

  it("pages changed rows by ascending change number through changedAfter", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'YQ==','Yg=='),($1,$2,$4,'Yw==','ZA=='),($1,$2,$5,'ZQ==','Zg==')
       RETURNING id`,
      [alice.userId, bob.userId, randomId(), randomId(), randomId()],
    );
    const headers = { authorization: `Bearer ${alice.token}` };
    for (const row of inserted.rows.slice(0, 2)) {
      const deleted = await app.inject({
        method: "DELETE",
        url: `/messages/${row.id}`,
        headers,
      });
      expect(deleted.statusCode).toBe(204);
    }
    const changes = await pool!.query<{ id: string; change_seq: string }>(
      `SELECT id, change_seq::text AS change_seq FROM messages
       WHERE id=ANY($1::uuid[]) AND change_seq IS NOT NULL ORDER BY change_seq`,
      [inserted.rows.map((row) => row.id)],
    );
    expect(changes.rows).toHaveLength(2);
    const firstPage = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}?changedAfter=0&limit=1`,
      headers,
    });
    expect(firstPage.json().hasMore).toBe(true);
    expect(firstPage.json().messages).toHaveLength(1);
    expect(firstPage.json().messages[0].changeSeq).toBe(
      changes.rows[0]!.change_seq,
    );
    const rest = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}?changedAfter=${changes.rows[0]!.change_seq}`,
      headers,
    });
    expect(
      rest.json().messages.map((message: { id: string }) => message.id),
    ).toEqual([changes.rows[1]!.id]);
    const all = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}?changedAfter=0`,
      headers,
    });
    expect(
      all
        .json()
        .messages.map((message: { changeSeq: string }) => message.changeSeq),
    ).toEqual(changes.rows.map((row) => row.change_seq));
    expect(all.json().hasMore).toBe(false);
  });

  it("validates changedAfter and respects the local clear threshold", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'YQ==','Yg==') RETURNING id`,
      [alice.userId, bob.userId, randomId()],
    );
    const headers = { authorization: `Bearer ${alice.token}` };
    const deleted = await app.inject({
      method: "DELETE",
      url: `/messages/${inserted.rows[0]!.id}`,
      headers,
    });
    expect(deleted.statusCode).toBe(204);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/history/${bob.userId}?changedAfter=1&before=5`,
          headers,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/history/${bob.userId}?changedAfter=1&after=0`,
          headers,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/history/${bob.userId}?changedAfter=abc`,
          headers,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/history/${bob.userId}?changedAfter=9223372036854775808`,
          headers,
        })
      ).statusCode,
    ).toBe(400);
    const beforeClear = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}?changedAfter=0`,
      headers,
    });
    expect(beforeClear.json().messages).toHaveLength(1);
    const clear = await app.inject({
      method: "DELETE",
      url: `/conversations/${bob.userId}`,
      headers,
    });
    expect(clear.statusCode).toBe(200);
    const afterClear = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}?changedAfter=0`,
      headers,
    });
    expect(afterClear.json().messages).toEqual([]);
  });

  it("erases only the author's messages in a chat and clears it locally", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{
      id: string;
      seq: string;
      sender_id: string;
    }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'YQ==','YjE='),($2,$1,$4,'Yg==','YjI='),
             ($1,$2,$5,'Yw==','YjM='),($2,$1,$6,'ZA==','YjQ=')
       RETURNING id, seq::text AS seq, sender_id`,
      [
        alice.userId,
        bob.userId,
        randomId(),
        randomId(),
        randomId(),
        randomId(),
      ],
    );
    const headers = { authorization: `Bearer ${alice.token}` };
    const response = await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      headers,
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      erased: 2,
      clearedBeforeSeq: inserted.rows[3]!.seq,
    });
    const rows = await pool!.query<{
      sender_id: string;
      ciphertext: string;
      sender_copy: string;
      deleted_at: Date | null;
      change_seq: string | null;
    }>(
      `SELECT sender_id, ciphertext, sender_copy, deleted_at, change_seq::text AS change_seq
       FROM messages WHERE id=ANY($1::uuid[])`,
      [inserted.rows.map((row) => row.id)],
    );
    expect(rows.rows).toHaveLength(4);
    for (const row of rows.rows) {
      if (row.sender_id === alice.userId) {
        expect(row.ciphertext).toBe("");
        expect(row.sender_copy).toBe("");
        expect(row.deleted_at).not.toBeNull();
        expect(BigInt(row.change_seq!)).toBeGreaterThan(0n);
      } else {
        expect(row.ciphertext).not.toBe("");
        expect(row.sender_copy).not.toBe("");
        expect(row.deleted_at).toBeNull();
        expect(row.change_seq).toBeNull();
      }
    }
    const authorHistory = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}`,
      headers,
    });
    expect(authorHistory.json().messages).toEqual([]);
    const peerHistory = await app.inject({
      method: "GET",
      url: `/history/${alice.userId}`,
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(peerHistory.json().messages).toHaveLength(4);
    const repeated = await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      headers,
      payload: {},
    });
    expect(repeated.json()).toEqual({
      erased: 0,
      clearedBeforeSeq: inserted.rows[3]!.seq,
    });
  });

  it("broadcasts messages_erased to the peer and conversation_cleared to the author's devices", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'YQ==','Yg=='),($1,$2,$4,'Yw==','ZA==')
       RETURNING seq::text AS seq`,
      [alice.userId, bob.userId, randomId(), randomId()],
    );
    const url = await listen();
    const first = (await connectAuth(alice.token, url)).socket;
    const second = (await connectAuth(alice.token, url)).socket;
    const peer = (await connectAuth(bob.token, url)).socket;
    const firstCleared = nextFrame(
      first,
      (frame) => frame.type === "conversation_cleared",
    );
    const secondCleared = nextFrame(
      second,
      (frame) => frame.type === "conversation_cleared",
    );
    const erased = nextFrame(peer, (frame) => frame.type === "messages_erased");
    const response = await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().erased).toBe(2);
    const [firstFrame, secondFrame, erasedFrame] = await Promise.all([
      firstCleared,
      secondCleared,
      erased,
    ]);
    expect(firstFrame).toEqual({
      type: "conversation_cleared",
      peerId: bob.userId,
      clearedBeforeSeq: response.json().clearedBeforeSeq,
      hidden: true,
    });
    expect(secondFrame).toEqual(firstFrame);
    expect(erasedFrame).toMatchObject({
      type: "messages_erased",
      from: alice.userId,
      to: bob.userId,
      upToSeq: inserted.rows[1]!.seq,
    });
    const change = (
      await pool!.query<{ change_seq: string }>(
        `SELECT max(change_seq)::text AS change_seq FROM messages
         WHERE sender_id=$1 AND recipient_id=$2`,
        [alice.userId, bob.userId],
      )
    ).rows[0]!;
    expect(erasedFrame.changeSeq).toBe(change.change_seq);
    first.close();
    second.close();
    peer.close();
  });

  it("does not send messages_erased for a chat with yourself", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    await pool!.query(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$1,$2,'YQ==','Yg==')`,
      [alice.userId, randomId()],
    );
    const url = await listen();
    const author = (await connectAuth(alice.token, url)).socket;
    const peer = (await connectAuth(bob.token, url)).socket;
    const cleared = nextFrame(
      author,
      (frame) => frame.type === "conversation_cleared",
    );
    const response = await app.inject({
      method: "POST",
      url: `/conversations/${alice.userId}/erase`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().erased).toBe(1);
    expect(await cleared).toEqual({
      type: "conversation_cleared",
      peerId: alice.userId,
      clearedBeforeSeq: response.json().clearedBeforeSeq,
      hidden: true,
    });
    const canary = nextFrame(
      peer,
      (frame) => frame.type === "message" && frame.from === alice.userId,
    );
    sendFrame(author, payload(bob.userId));
    await canary;
    expect(
      (frameBuffers.get(peer) ?? []).some(
        (frame) => frame.type === "messages_erased",
      ),
    ).toBe(false);
    author.close();
    peer.close();
  });

  it("rejects an erase request with a non-empty body or a malformed peer id", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const headers = { authorization: `Bearer ${alice.token}` };
    const withBody = await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      headers,
      payload: { extra: true },
    });
    expect(withBody.statusCode).toBe(400);
    expect(withBody.json()).toEqual({ error: "invalid_request" });
    const listBody = await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      headers,
      payload: [],
    });
    expect(listBody.statusCode).toBe(400);
    const malformed = await app.inject({
      method: "POST",
      url: "/conversations/mallory/erase",
      headers,
      payload: {},
    });
    expect(malformed.statusCode).toBe(400);
    const unauthorized = await app.inject({
      method: "POST",
      url: `/conversations/${bob.userId}/erase`,
      payload: {},
    });
    expect(unauthorized.statusCode).toBe(401);
  });

  it("delivers an erased undelivered message to the mailbox with deleted true", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const url = await listen();
    const sender = (await connectAuth(alice.token, url)).socket;
    const clientMsgId = randomId();
    const sent = nextFrame(
      sender,
      (frame) => frame.type === "sent" && frame.clientMsgId === clientMsgId,
    );
    sendFrame(sender, payload(bob.userId, clientMsgId));
    const sentFrame = await sent;
    const deleted = await app.inject({
      method: "DELETE",
      url: `/messages/${String(sentFrame.id)}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(deleted.statusCode).toBe(204);
    const recipient = (await connectAuth(bob.token, url)).socket;
    const mailbox = await nextFrame(
      recipient,
      (frame) => frame.type === "message" && frame.id === sentFrame.id,
    );
    expect(mailbox).toMatchObject({
      type: "message",
      id: sentFrame.id,
      from: alice.userId,
      ciphertext: "",
      deleted: true,
    });
    sender.close();
    recipient.close();
  });

  it("does not resurrect an erased message on a repeated clientMsgId", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const url = await listen();
    const socket = (await connectAuth(alice.token, url)).socket;
    const clientMsgId = randomId();
    const firstSent = nextFrame(
      socket,
      (frame) => frame.type === "sent" && frame.clientMsgId === clientMsgId,
    );
    sendFrame(socket, payload(bob.userId, clientMsgId));
    const original = await firstSent;
    const deleted = await app.inject({
      method: "DELETE",
      url: `/messages/${String(original.id)}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(deleted.statusCode).toBe(204);
    const repeatedSent = nextFrame(
      socket,
      (frame) => frame.type === "sent" && frame.clientMsgId === clientMsgId,
    );
    sendFrame(socket, payload(bob.userId, clientMsgId));
    expect((await repeatedSent).id).toBe(original.id);
    const row = (
      await pool!.query<{
        total: number;
        ciphertext: string | null;
        sender_copy: string | null;
        deleted_at: Date | null;
      }>(
        `SELECT count(*)::int AS total, max(ciphertext) AS ciphertext,
                max(sender_copy) AS sender_copy, max(deleted_at) AS deleted_at
         FROM messages WHERE sender_id=$1 AND client_msg_id=$2`,
        [alice.userId, clientMsgId],
      )
    ).rows[0]!;
    expect(row.total).toBe(1);
    expect(row.ciphertext).toBe("");
    expect(row.sender_copy).toBe("");
    expect(row.deleted_at).not.toBeNull();
    socket.close();
  });

  it("exposes lastChangeSeq per chat in the conversation list", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'YQ==','Yg==') RETURNING id`,
      [alice.userId, bob.userId, randomId()],
    );
    const headers = { authorization: `Bearer ${alice.token}` };
    const initial = await app.inject({
      method: "GET",
      url: "/conversations",
      headers,
    });
    expect(initial.json().conversations).toMatchObject([
      { peerId: bob.userId, lastChangeSeq: "0" },
    ]);
    const deleted = await app.inject({
      method: "DELETE",
      url: `/messages/${inserted.rows[0]!.id}`,
      headers,
    });
    expect(deleted.statusCode).toBe(204);
    const change = (
      await pool!.query<{ change_seq: string }>(
        "SELECT change_seq::text AS change_seq FROM messages WHERE id=$1",
        [inserted.rows[0]!.id],
      )
    ).rows[0]!;
    const after = await app.inject({
      method: "GET",
      url: "/conversations",
      headers,
    });
    expect(after.json().conversations).toMatchObject([
      { peerId: bob.userId, lastChangeSeq: change.change_seq },
    ]);
  });

  it("marks history, conversation, and error responses as no-store", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const history = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(history.headers["cache-control"]).toBe("no-store");
    const conversations = await app.inject({
      method: "GET",
      url: "/conversations",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(conversations.headers["cache-control"]).toBe("no-store");
    const unauthorized = await app.inject({
      method: "GET",
      url: "/conversations",
    });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.headers["cache-control"]).toBe("no-store");
  });

  it("replaces the author's own message in place and keeps its sequence and time", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{
      id: string;
      seq: string;
      created_at: Date;
      delivered_at: Date | null;
    }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy,delivered_at)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==',now())
       RETURNING id, seq::text AS seq, created_at, delivered_at`,
      [alice.userId, bob.userId, randomId()],
    );
    const before = inserted.rows[0]!;
    const headers = { authorization: `Bearer ${alice.token}` };
    const edit = (ciphertext: string, senderCopy: string) =>
      app.inject({
        method: "PUT",
        url: `/messages/${before.id}`,
        headers,
        payload: {
          ciphertext: Buffer.from(ciphertext).toString("base64"),
          senderCopy: Buffer.from(senderCopy).toString("base64"),
        },
      });
    const state = async () =>
      (
        await pool!.query<{
          ciphertext: string;
          sender_copy: string;
          deleted_at: Date | null;
          change_seq: string | null;
          seq: string;
          created_at: Date;
          delivered_at: Date | null;
        }>(
          `SELECT ciphertext, sender_copy, deleted_at, change_seq::text AS change_seq,
                  seq::text AS seq, created_at, delivered_at FROM messages WHERE id=$1`,
          [before.id],
        )
      ).rows[0]!;
    const first = await edit("cipher-v2", "copy-v2");
    expect(first.statusCode).toBe(204);
    expect(first.body).toBe("");
    const firstState = await state();
    expect(firstState.ciphertext).toBe(
      Buffer.from("cipher-v2").toString("base64"),
    );
    expect(firstState.sender_copy).toBe(
      Buffer.from("copy-v2").toString("base64"),
    );
    expect(firstState.deleted_at).toBeNull();
    expect(BigInt(firstState.change_seq!)).toBeGreaterThan(0n);
    expect(firstState.seq).toBe(before.seq);
    expect(firstState.created_at.toISOString()).toBe(
      before.created_at.toISOString(),
    );
    expect(firstState.delivered_at!.toISOString()).toBe(
      before.delivered_at!.toISOString(),
    );
    const second = await edit("cipher-v3", "copy-v3");
    expect(second.statusCode).toBe(204);
    const secondState = await state();
    expect(BigInt(secondState.change_seq!)).toBeGreaterThan(
      BigInt(firstState.change_seq!),
    );
    expect(secondState.ciphertext).toBe(
      Buffer.from("cipher-v3").toString("base64"),
    );
    expect(secondState.seq).toBe(before.seq);
    expect(secondState.created_at.toISOString()).toBe(
      before.created_at.toISOString(),
    );
  });

  it("sends message_updated with the ciphertext payload to an online recipient", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string; seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id, seq::text AS seq`,
      [alice.userId, bob.userId, randomId()],
    );
    const message = inserted.rows[0]!;
    const ciphertext = Buffer.from("cipher-v2").toString("base64");
    const url = await listen();
    const recipient = (await connectAuth(bob.token, url)).socket;
    const updated = nextFrame(
      recipient,
      (frame) => frame.type === "message_updated",
    );
    const response = await app.inject({
      method: "PUT",
      url: `/messages/${message.id}`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {
        ciphertext,
        senderCopy: Buffer.from("copy-v2").toString("base64"),
      },
    });
    expect(response.statusCode).toBe(204);
    const change = (
      await pool!.query<{ change_seq: string }>(
        "SELECT change_seq::text AS change_seq FROM messages WHERE id=$1",
        [message.id],
      )
    ).rows[0]!.change_seq;
    expect(await updated).toEqual({
      type: "message_updated",
      id: message.id,
      from: alice.userId,
      to: bob.userId,
      seq: message.seq,
      changeSeq: change,
      payload: ciphertext,
    });
    recipient.close();
  });

  it("sends the author's sender copy to the author's other devices", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string; seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id, seq::text AS seq`,
      [alice.userId, bob.userId, randomId()],
    );
    const message = inserted.rows[0]!;
    const senderCopy = Buffer.from("copy-v2").toString("base64");
    const url = await listen();
    const editing = (await connectAuth(alice.token, url)).socket;
    const other = (await connectAuth(alice.token, url)).socket;
    const otherUpdated = nextFrame(
      other,
      (frame) => frame.type === "message_updated",
    );
    const editingUpdated = nextFrame(
      editing,
      (frame) => frame.type === "message_updated",
    );
    const response = await app.inject({
      method: "PUT",
      url: `/messages/${message.id}`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {
        ciphertext: Buffer.from("cipher-v2").toString("base64"),
        senderCopy,
      },
    });
    expect(response.statusCode).toBe(204);
    expect(await otherUpdated).toMatchObject({
      type: "message_updated",
      id: message.id,
      from: alice.userId,
      to: bob.userId,
      seq: message.seq,
      payload: senderCopy,
    });
    expect(await editingUpdated).toMatchObject({
      id: message.id,
      payload: senderCopy,
    });
    editing.close();
    other.close();
  });

  it("sends a single message_updated frame with the sender copy in Favorites", async () => {
    const alice = await createAccount();
    const inserted = await pool!.query<{ id: string; seq: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$1,$2,'YQ==','Yg==') RETURNING id, seq::text AS seq`,
      [alice.userId, randomId()],
    );
    const note = inserted.rows[0]!;
    const senderCopy = Buffer.from("copy-v2").toString("base64");
    const url = await listen();
    const socket = (await connectAuth(alice.token, url)).socket;
    const updated = nextFrame(
      socket,
      (frame) => frame.type === "message_updated",
    );
    const response = await app.inject({
      method: "PUT",
      url: `/messages/${note.id}`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {
        ciphertext: Buffer.from("cipher-v2").toString("base64"),
        senderCopy,
      },
    });
    expect(response.statusCode).toBe(204);
    expect(await updated).toMatchObject({
      type: "message_updated",
      id: note.id,
      from: alice.userId,
      to: alice.userId,
      seq: note.seq,
      payload: senderCopy,
    });
    const markerMsgId = randomId();
    const sent = nextFrame(
      socket,
      (frame) => frame.type === "sent" && frame.clientMsgId === markerMsgId,
    );
    sendFrame(socket, payload(alice.userId, markerMsgId));
    await sent;
    expect(
      (frameBuffers.get(socket) ?? []).filter(
        (frame) => frame.type === "message_updated" && frame.id === note.id,
      ),
    ).toHaveLength(0);
    socket.close();
  });

  it("returns 404 for another user's message update and leaves it intact", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
      [alice.userId, bob.userId, randomId()],
    );
    const id = inserted.rows[0]!.id;
    const headers = { authorization: `Bearer ${bob.token}` };
    const body = {
      ciphertext: Buffer.from("cipher-v2").toString("base64"),
      senderCopy: Buffer.from("copy-v2").toString("base64"),
    };
    const foreign = await app.inject({
      method: "PUT",
      url: `/messages/${id}`,
      headers,
      payload: body,
    });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toEqual({ error: "not_found" });
    const unknown = await app.inject({
      method: "PUT",
      url: `/messages/${randomUUID()}`,
      headers,
      payload: body,
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toEqual({ error: "not_found" });
    expect(
      (
        await pool!.query(
          `SELECT ciphertext, sender_copy, deleted_at, change_seq FROM messages WHERE id=$1`,
          [id],
        )
      ).rows[0],
    ).toEqual({
      ciphertext: "Y2lwaGVy",
      sender_copy: "Y29weQ==",
      deleted_at: null,
      change_seq: null,
    });
  });

  it("returns 409 for an erased message update and keeps it empty", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
      [alice.userId, bob.userId, randomId()],
    );
    const id = inserted.rows[0]!.id;
    const headers = { authorization: `Bearer ${alice.token}` };
    expect(
      (await app.inject({ method: "DELETE", url: `/messages/${id}`, headers }))
        .statusCode,
    ).toBe(204);
    const erased = (
      await pool!.query<{ change_seq: string; deleted_at: Date }>(
        "SELECT change_seq::text AS change_seq, deleted_at FROM messages WHERE id=$1",
        [id],
      )
    ).rows[0]!;
    const response = await app.inject({
      method: "PUT",
      url: `/messages/${id}`,
      headers,
      payload: {
        ciphertext: Buffer.from("cipher-v2").toString("base64"),
        senderCopy: Buffer.from("copy-v2").toString("base64"),
      },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "message_deleted" });
    expect(
      (
        await pool!.query(
          `SELECT ciphertext, sender_copy, deleted_at, change_seq::text AS change_seq
           FROM messages WHERE id=$1`,
          [id],
        )
      ).rows[0],
    ).toEqual({
      ciphertext: "",
      sender_copy: "",
      deleted_at: erased.deleted_at,
      change_seq: erased.change_seq,
    });
  });

  it("rejects message updates with a non-UUID id or extra body fields", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
      [alice.userId, bob.userId, randomId()],
    );
    const id = inserted.rows[0]!.id;
    const headers = { authorization: `Bearer ${alice.token}` };
    const ciphertext = Buffer.from("cipher-v2").toString("base64");
    const senderCopy = Buffer.from("copy-v2").toString("base64");
    const malformed = await app.inject({
      method: "PUT",
      url: "/messages/not-a-uuid",
      headers,
      payload: { ciphertext, senderCopy },
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toEqual({ error: "invalid_request" });
    for (const body of [
      { ciphertext, senderCopy, to: bob.userId },
      { ciphertext, senderCopy, rev: 1 },
      { senderCopy },
      {},
    ]) {
      const response = await app.inject({
        method: "PUT",
        url: `/messages/${id}`,
        headers,
        payload: body,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "invalid_request" });
    }
    expect(
      (
        await pool!.query(
          `SELECT ciphertext, sender_copy, deleted_at, change_seq FROM messages WHERE id=$1`,
          [id],
        )
      ).rows[0],
    ).toEqual({
      ciphertext: "Y2lwaGVy",
      sender_copy: "Y29weQ==",
      deleted_at: null,
      change_seq: null,
    });
  });

  it("rejects message updates with bad base64 or oversized payloads", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
      [alice.userId, bob.userId, randomId()],
    );
    const id = inserted.rows[0]!.id;
    const headers = { authorization: `Bearer ${alice.token}` };
    const ciphertext = Buffer.from("cipher-v2").toString("base64");
    const senderCopy = Buffer.from("copy-v2").toString("base64");
    const oversized = Buffer.alloc(64 * 1024 + 1).toString("base64");
    for (const body of [
      { ciphertext, senderCopy: "%%%=" },
      { ciphertext: "not base64!", senderCopy },
      { ciphertext, senderCopy: "" },
      { ciphertext: "", senderCopy },
      { ciphertext, senderCopy: oversized },
      { ciphertext: oversized, senderCopy },
    ]) {
      const response = await app.inject({
        method: "PUT",
        url: `/messages/${id}`,
        headers,
        payload: body,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "invalid_request" });
    }
    expect(
      (
        await pool!.query(
          `SELECT ciphertext, sender_copy, deleted_at, change_seq FROM messages WHERE id=$1`,
          [id],
        )
      ).rows[0],
    ).toEqual({
      ciphertext: "Y2lwaGVy",
      sender_copy: "Y29weQ==",
      deleted_at: null,
      change_seq: null,
    });
  });

  it("rejects unauthenticated message updates", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
      [alice.userId, bob.userId, randomId()],
    );
    const response = await app.inject({
      method: "PUT",
      url: `/messages/${inserted.rows[0]!.id}`,
      payload: {
        ciphertext: Buffer.from("cipher-v2").toString("base64"),
        senderCopy: Buffer.from("copy-v2").toString("base64"),
      },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
  });

  it("serves the edited version and its change number, and finds it through changedAfter", async () => {
    const alice = await createAccount();
    const bob = await createAccount();
    const inserted = await pool!.query<{ id: string }>(
      `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
       VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
      [alice.userId, bob.userId, randomId()],
    );
    const id = inserted.rows[0]!.id;
    const ciphertext = Buffer.from("cipher-v2").toString("base64");
    const senderCopy = Buffer.from("copy-v2").toString("base64");
    const edited = await app.inject({
      method: "PUT",
      url: `/messages/${id}`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { ciphertext, senderCopy },
    });
    expect(edited.statusCode).toBe(204);
    const change = (
      await pool!.query<{ change_seq: string }>(
        "SELECT change_seq::text AS change_seq FROM messages WHERE id=$1",
        [id],
      )
    ).rows[0]!.change_seq;
    const authorHistory = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    const peerHistory = await app.inject({
      method: "GET",
      url: `/history/${alice.userId}`,
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(
      (authorHistory.json().messages as Array<{ id: string }>).find(
        (message) => message.id === id,
      ),
    ).toMatchObject({ payload: senderCopy, changeSeq: change, deleted: false });
    expect(
      (peerHistory.json().messages as Array<{ id: string }>).find(
        (message) => message.id === id,
      ),
    ).toMatchObject({ payload: ciphertext, changeSeq: change, deleted: false });
    const changed = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}?changedAfter=0`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(
      (changed.json().messages as Array<{ id: string; payload: string }>).map(
        (message) => message.id,
      ),
    ).toContain(id);
    expect(
      (changed.json().messages as Array<{ id: string; payload: string }>).find(
        (message) => message.id === id,
      )!.payload,
    ).toBe(senderCopy);
    const upToDate = await app.inject({
      method: "GET",
      url: `/history/${bob.userId}?changedAfter=${change}`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(upToDate.json().messages).toEqual([]);
  });

  describe("recipient hidden messages", () => {
    it("hides an incoming message for the recipient and keeps the sender copy", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const inserted = await pool!.query<{ id: string }>(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
        [alice.userId, bob.userId, randomId()],
      );
      const id = inserted.rows[0]!.id;
      const response = await app.inject({
        method: "POST",
        url: "/messages/hide",
        headers: { authorization: `Bearer ${bob.token}` },
        payload: { ids: [id] },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        hidden: number;
        changeSeq: string | null;
      };
      expect(body.hidden).toBe(1);
      expect(body.changeSeq).toEqual(expect.any(String));
      const row = (
        await pool!.query<{
          ciphertext: string;
          sender_copy: string;
          recipient_deleted_at: Date | null;
          deleted_at: Date | null;
          change_seq: string;
        }>(
          `SELECT ciphertext, sender_copy, recipient_deleted_at, deleted_at,
                  change_seq::text AS change_seq
           FROM messages WHERE id=$1`,
          [id],
        )
      ).rows[0]!;
      expect(row.ciphertext).toBe("");
      expect(row.sender_copy).toBe("Y29weQ==");
      expect(row.recipient_deleted_at).not.toBeNull();
      expect(row.deleted_at).toBeNull();
      expect(row.change_seq).toBe(body.changeSeq);
      const recipientHistory = await app.inject({
        method: "GET",
        url: `/history/${alice.userId}`,
        headers: { authorization: `Bearer ${bob.token}` },
      });
      expect(recipientHistory.json().messages).toContainEqual(
        expect.objectContaining({
          id,
          hidden: true,
          deleted: true,
          payload: "",
          changeSeq: body.changeSeq,
        }),
      );
      const senderHistory = await app.inject({
        method: "GET",
        url: `/history/${bob.userId}`,
        headers: { authorization: `Bearer ${alice.token}` },
      });
      expect(senderHistory.json().messages).toContainEqual(
        expect.objectContaining({
          id,
          hidden: false,
          deleted: false,
          payload: "Y29weQ==",
        }),
      );
    });

    it("ignores foreign, own, unknown, repeated and Favorites rows", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const carol = await createAccount();
      const inserted = await pool!.query<{ id: string }>(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
        [alice.userId, bob.userId, randomId()],
      );
      const id = inserted.rows[0]!.id;
      const note = (
        await pool!.query<{ id: string }>(
          `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
           VALUES($1,$1,$2,'bm90ZQ==','bm90ZS1jb3B5') RETURNING id`,
          [alice.userId, randomId()],
        )
      ).rows[0]!.id;
      const intact = async (messageId: string) =>
        (
          await pool!.query<{
            ciphertext: string;
            recipient_deleted_at: Date | null;
            change_seq: string | null;
          }>(
            `SELECT ciphertext, recipient_deleted_at, change_seq::text AS change_seq
             FROM messages WHERE id=$1`,
            [messageId],
          )
        ).rows[0]!;
      const hide = (token: string, ids: string[]) =>
        app.inject({
          method: "POST",
          url: "/messages/hide",
          headers: { authorization: `Bearer ${token}` },
          payload: { ids },
        });
      const sender = await hide(alice.token, [id]);
      expect(sender.statusCode).toBe(200);
      expect(sender.json()).toEqual({ hidden: 0, changeSeq: null });
      expect(await intact(id)).toEqual({
        ciphertext: "Y2lwaGVy",
        recipient_deleted_at: null,
        change_seq: null,
      });
      const third = await hide(carol.token, [id]);
      expect(third.json()).toEqual({ hidden: 0, changeSeq: null });
      const unknown = await hide(bob.token, [randomUUID()]);
      expect(unknown.statusCode).toBe(200);
      expect(unknown.json()).toEqual({ hidden: 0, changeSeq: null });
      const favorites = await hide(alice.token, [note]);
      expect(favorites.json()).toEqual({ hidden: 0, changeSeq: null });
      expect(await intact(note)).toEqual({
        ciphertext: "bm90ZQ==",
        recipient_deleted_at: null,
        change_seq: null,
      });
      const hidden = await hide(bob.token, [id]);
      expect(hidden.statusCode).toBe(200);
      expect(hidden.json()).toEqual({
        hidden: 1,
        changeSeq: expect.any(String),
      });
      const repeat = await hide(bob.token, [id]);
      expect(repeat.json()).toEqual({ hidden: 0, changeSeq: null });
      const row = await intact(id);
      expect(row.ciphertext).toBe("");
      expect(row.recipient_deleted_at).not.toBeNull();
      expect(row.change_seq).toBe(hidden.json().changeSeq);
    });

    it("does not resurrect a hidden recipient copy on a sender edit", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const inserted = await pool!.query<{ id: string }>(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
        [alice.userId, bob.userId, randomId()],
      );
      const id = inserted.rows[0]!.id;
      const hidden = await app.inject({
        method: "POST",
        url: "/messages/hide",
        headers: { authorization: `Bearer ${bob.token}` },
        payload: { ids: [id] },
      });
      expect(hidden.statusCode).toBe(200);
      const url = await listen();
      const sender = (await connectAuth(alice.token, url)).socket;
      const recipient = (await connectAuth(bob.token, url)).socket;
      const senderCopy = Buffer.from("copy-v2").toString("base64");
      const senderUpdated = nextFrame(
        sender,
        (frame) => frame.type === "message_updated" && frame.id === id,
      );
      const edited = await app.inject({
        method: "PUT",
        url: `/messages/${id}`,
        headers: { authorization: `Bearer ${alice.token}` },
        payload: {
          ciphertext: Buffer.from("cipher-v2").toString("base64"),
          senderCopy,
        },
      });
      expect(edited.statusCode).toBe(204);
      expect(await senderUpdated).toMatchObject({
        type: "message_updated",
        id,
        payload: senderCopy,
      });
      const pong = nextFrame(recipient, (frame) => frame.type === "pong");
      sendFrame(recipient, { type: "ping" });
      await pong;
      expect(
        (frameBuffers.get(recipient) ?? []).some(
          (frame) => frame.type === "message_updated" && frame.id === id,
        ),
      ).toBe(false);
      const stored = (
        await pool!.query<{
          ciphertext: string;
          sender_copy: string;
          recipient_deleted_at: Date | null;
          deleted_at: Date | null;
        }>(
          `SELECT ciphertext, sender_copy, recipient_deleted_at, deleted_at
           FROM messages WHERE id=$1`,
          [id],
        )
      ).rows[0]!;
      expect(stored.ciphertext).toBe("");
      expect(stored.sender_copy).toBe(senderCopy);
      expect(stored.recipient_deleted_at).not.toBeNull();
      expect(stored.deleted_at).toBeNull();
      const deleted = await app.inject({
        method: "DELETE",
        url: `/messages/${id}`,
        headers: { authorization: `Bearer ${alice.token}` },
      });
      expect(deleted.statusCode).toBe(204);
      sender.close();
      recipient.close();
    });

    it("sends messages_hidden to every recipient socket and not to the sender", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const url = await listen();
      const first = (await connectAuth(bob.token, url)).socket;
      const second = (await connectAuth(bob.token, url)).socket;
      const sender = (await connectAuth(alice.token, url)).socket;
      const inserted = await pool!.query<{ id: string }>(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
        [alice.userId, bob.userId, randomId()],
      );
      const id = inserted.rows[0]!.id;
      const firstFrame = nextFrame(
        first,
        (frame) => frame.type === "messages_hidden",
      );
      const secondFrame = nextFrame(
        second,
        (frame) => frame.type === "messages_hidden",
      );
      const hide = () =>
        app.inject({
          method: "POST",
          url: "/messages/hide",
          headers: { authorization: `Bearer ${bob.token}` },
          payload: { ids: [id] },
        });
      const response = await hide();
      expect(response.statusCode).toBe(200);
      const expected = {
        type: "messages_hidden",
        ids: [id],
        changeSeq: response.json().changeSeq,
      };
      expect(await firstFrame).toEqual(expected);
      expect(await secondFrame).toEqual(expected);
      const senderPong = nextFrame(sender, (frame) => frame.type === "pong");
      sendFrame(sender, { type: "ping" });
      await senderPong;
      expect(
        (frameBuffers.get(sender) ?? []).some(
          (frame) => frame.type === "messages_hidden",
        ),
      ).toBe(false);
      const repeat = await hide();
      expect(repeat.json()).toEqual({ hidden: 0, changeSeq: null });
      const repeatPong = nextFrame(first, (frame) => frame.type === "pong");
      sendFrame(first, { type: "ping" });
      await repeatPong;
      expect(
        (frameBuffers.get(first) ?? []).some(
          (frame) => frame.type === "messages_hidden",
        ),
      ).toBe(false);
      first.close();
      second.close();
      sender.close();
    });

    it("does not deliver a hidden undelivered message to the recipient mailbox", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const url = await listen();
      const sender = (await connectAuth(alice.token, url)).socket;
      const clientMsgId = randomId();
      const sent = nextFrame(
        sender,
        (frame) => frame.type === "sent" && frame.clientMsgId === clientMsgId,
      );
      sendFrame(sender, payload(bob.userId, clientMsgId));
      const sentFrame = await sent;
      const hidden = await app.inject({
        method: "POST",
        url: "/messages/hide",
        headers: { authorization: `Bearer ${bob.token}` },
        payload: { ids: [String(sentFrame.id)] },
      });
      expect(hidden.statusCode).toBe(200);
      expect(hidden.json().hidden).toBe(1);
      const recipient = (await connectAuth(bob.token, url)).socket;
      const pong = nextFrame(recipient, (frame) => frame.type === "pong");
      sendFrame(recipient, { type: "ping" });
      await pong;
      expect(
        (frameBuffers.get(recipient) ?? []).some(
          (frame) => frame.type === "message" && frame.id === sentFrame.id,
        ),
      ).toBe(false);
      sender.close();
      recipient.close();
    });

    it("validates hide requests and returns hidden rows through changedAfter", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const inserted = await pool!.query<{ id: string }>(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$2,$3,'Y2lwaGVy','Y29weQ==') RETURNING id`,
        [alice.userId, bob.userId, randomId()],
      );
      const id = inserted.rows[0]!.id;
      const headers = { authorization: `Bearer ${bob.token}` };
      const invalidBodies = [
        { ids: [] },
        { ids: ["not-a-uuid"] },
        { ids: Array.from({ length: 101 }, () => randomUUID()) },
        { ids: [id, id] },
        { ids: [id], extra: true },
      ];
      for (const body of invalidBodies) {
        const response = await app.inject({
          method: "POST",
          url: "/messages/hide",
          headers,
          payload: body,
        });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: "invalid_request" });
      }
      const unauthorized = await app.inject({
        method: "POST",
        url: "/messages/hide",
        payload: { ids: [id] },
      });
      expect(unauthorized.statusCode).toBe(401);
      expect(unauthorized.json()).toEqual({ error: "unauthorized" });
      const hidden = await app.inject({
        method: "POST",
        url: "/messages/hide",
        headers,
        payload: { ids: [id] },
      });
      expect(hidden.statusCode).toBe(200);
      const changed = await app.inject({
        method: "GET",
        url: `/history/${alice.userId}?changedAfter=0`,
        headers,
      });
      expect(changed.statusCode).toBe(200);
      expect(changed.json().messages).toContainEqual(
        expect.objectContaining({
          id,
          hidden: true,
          deleted: true,
          payload: "",
          changeSeq: hidden.json().changeSeq,
        }),
      );
    });

    const conversationFor = async (token: string, peerId: string) =>
      (
        (
          await app.inject({
            method: "GET",
            url: "/conversations",
            headers: { authorization: `Bearer ${token}` },
          })
        ).json().conversations as Array<{
          peerId: string;
          unreadCount: number;
          lastChangeSeq: string;
        }>
      ).find((item) => item.peerId === peerId);

    it("keeps the chat and lastChangeSeq when the recipient hides one of two unread messages", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const inserted = await pool!.query<{ id: string }>(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$2,$3,'YQ==','Yg=='),($1,$2,$4,'Yw==','ZA==') RETURNING id`,
        [alice.userId, bob.userId, randomId(), randomId()],
      );
      const before = await conversationFor(bob.token, alice.userId);
      expect(before?.unreadCount).toBe(2);
      const hidden = await app.inject({
        method: "POST",
        url: "/messages/hide",
        headers: { authorization: `Bearer ${bob.token}` },
        payload: { ids: [inserted.rows[0]!.id] },
      });
      expect(hidden.statusCode).toBe(200);
      const changeSeq = hidden.json().changeSeq as string;
      const after = await conversationFor(bob.token, alice.userId);
      expect(after).toMatchObject({ peerId: alice.userId, unreadCount: 1 });
      expect(after?.lastChangeSeq).toBe(changeSeq);
      expect(BigInt(after!.lastChangeSeq)).toBeGreaterThan(
        BigInt(before!.lastChangeSeq),
      );
    });

    it("keeps a chat whose incoming messages are all hidden with zero unread", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const inserted = await pool!.query<{ id: string }>(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$2,$3,'YQ==','Yg==') RETURNING id`,
        [alice.userId, bob.userId, randomId()],
      );
      const hidden = await app.inject({
        method: "POST",
        url: "/messages/hide",
        headers: { authorization: `Bearer ${bob.token}` },
        payload: { ids: [inserted.rows[0]!.id] },
      });
      expect(hidden.statusCode).toBe(200);
      const conversation = await conversationFor(bob.token, alice.userId);
      expect(conversation).toMatchObject({
        peerId: alice.userId,
        unreadCount: 0,
        lastChangeSeq: hidden.json().changeSeq,
      });
    });

    it("keeps the sender chat and unread count and raises lastChangeSeq after hiding", async () => {
      const alice = await createAccount();
      const bob = await createAccount();
      const mine = await pool!.query<{ id: string }>(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$2,$3,'YQ==','Yg==') RETURNING id`,
        [alice.userId, bob.userId, randomId()],
      );
      await pool!.query(
        `INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy)
         VALUES($1,$2,$3,'Yw==','ZA==')`,
        [bob.userId, alice.userId, randomId()],
      );
      const before = await conversationFor(alice.token, bob.userId);
      expect(before?.unreadCount).toBe(1);
      const hidden = await app.inject({
        method: "POST",
        url: "/messages/hide",
        headers: { authorization: `Bearer ${bob.token}` },
        payload: { ids: [mine.rows[0]!.id] },
      });
      expect(hidden.statusCode).toBe(200);
      const changeSeq = hidden.json().changeSeq as string;
      const after = await conversationFor(alice.token, bob.userId);
      expect(after).toMatchObject({ peerId: bob.userId, unreadCount: 1 });
      expect(after?.lastChangeSeq).toBe(changeSeq);
      expect(BigInt(after!.lastChangeSeq)).toBeGreaterThan(
        BigInt(before!.lastChangeSeq),
      );
    });
  });

  it("registers a device and exposes it as the current decrypted label", async () => {
    const accountKeys = deriveKeys(generateMnemonic(12));
    const { deviceId, deviceLabel, response } =
      await registerDevice(accountKeys);
    expect(response.statusCode).toBe(200);
    expect(response.json().deviceId).toBe(deviceId);
    const me = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: `Bearer ${response.json().token}` },
    });
    expect(me.statusCode).toBe(200);
    const devices = await app.inject({
      method: "GET",
      url: "/devices",
      headers: { authorization: `Bearer ${response.json().token}` },
    });
    expect(devices.statusCode).toBe(200);
    expect(devices.json().devices).toHaveLength(1);
    expect(devices.json().devices[0]).toMatchObject({
      deviceId,
      labelCiphertext: deviceLabel,
      current: true,
    });
    expect(
      decryptDeviceLabel({
        historyKey: accountKeys.historyKey,
        deviceId,
        blob: devices.json().devices[0].labelCiphertext,
      }),
    ).toEqual({ browser: "Test Browser", os: "Test OS" });
  });

  it("rejects invalid registration signatures and writes no device rows", async () => {
    const challenge = await createChallenge();
    const device = generateDeviceKeys();
    const response = await app.inject({
      method: "POST",
      url: "/auth/device/register",
      headers: { "x-forwarded-for": challenge.forwardedFor },
      payload: {
        challengeId: challenge.challengeId,
        identityPublicKey,
        encryptionPublicKey,
        keyBindingSignature: bytesToHex(
          signKeyBinding(keys.identity.privateKey, keys.encryption.publicKey),
        ),
        devicePublicKey: bytesToHex(device.publicKey),
        deviceLabel: "dmFsaWQ=",
        signature: bytesToHex(
          signDeviceRegistration(
            keys.identity.privateKey,
            challenge.challengeId,
            challenge.challenge,
            generateDeviceKeys().publicKey,
          ),
        ),
      },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "invalid_credentials" });
  });

  it("rejects reused and malformed device registration challenges", async () => {
    const first = await registerDevice();
    expect(first.response.statusCode).toBe(200);
    const repeated = await app.inject({
      method: "POST",
      url: "/auth/device/register",
      headers: { "x-forwarded-for": first.challenge.forwardedFor },
      payload: {
        challengeId: first.challenge.challengeId,
        identityPublicKey,
        encryptionPublicKey,
        keyBindingSignature: bytesToHex(
          signKeyBinding(keys.identity.privateKey, keys.encryption.publicKey),
        ),
        devicePublicKey: bytesToHex(first.device.publicKey),
        deviceLabel: first.deviceLabel,
        signature: "00".repeat(64),
      },
    });
    expect(repeated.statusCode).toBe(401);
    const malformed = await app.inject({
      method: "POST",
      url: "/auth/device/login",
      payload: { challengeId: "X", deviceId: "x", signature: "x" },
    });
    expect(malformed.statusCode).toBe(401);
  });

  it("logs one redacted reason for every device login rejection", async () => {
    const warning = vi
      .spyOn(app.log, "warn")
      .mockImplementation(() => undefined);
    const sensitive = new Set<string>();
    const sendLogin = async (payload: Record<string, string>) => {
      for (const key of ["deviceId", "challengeId", "signature"])
        if (payload[key]) sensitive.add(payload[key]!);
      return app.inject({
        method: "POST",
        url: "/auth/device/login",
        payload,
      });
    };
    try {
      await sendLogin({
        challengeId: "a".repeat(32),
        deviceId: "b".repeat(64),
        signature: "c".repeat(128),
        extra: "bad",
      });
      await sendLogin({
        challengeId: "d".repeat(32),
        deviceId: "e".repeat(64),
        signature: "f".repeat(128),
      });
      const expired = await createChallenge();
      const expiredPayload = {
        challengeId: expired.challengeId,
        deviceId: "1".repeat(64),
        signature: "2".repeat(128),
      };
      clock += 61_000;
      await sendLogin(expiredPayload);
      const unknownChallenge = await createChallenge();
      await sendLogin({
        challengeId: unknownChallenge.challengeId,
        deviceId: "3".repeat(64),
        signature: "4".repeat(128),
      });
      const registered = await registerDevice();
      const badSignatureChallenge = await createChallenge();
      await sendLogin({
        challengeId: badSignatureChallenge.challengeId,
        deviceId: registered.deviceId,
        signature: "5".repeat(128),
      });
      await pool!.query(
        "UPDATE devices SET revoked_at=now() WHERE device_id=$1",
        [registered.deviceId],
      );
      const revokedChallenge = await createChallenge();
      await sendLogin({
        challengeId: revokedChallenge.challengeId,
        deviceId: registered.deviceId,
        signature: bytesToHex(
          signDeviceAuth(
            registered.device.privateKey,
            revokedChallenge.challengeId,
            revokedChallenge.challenge,
          ),
        ),
      });
      const serialized = JSON.stringify(warning.mock.calls);
      expect(warning).toHaveBeenCalledTimes(6);
      expect(warning.mock.calls.map(([entry]) => entry)).toEqual([
        { reason: "bad_request" },
        { reason: "challenge_missing" },
        { reason: "challenge_expired" },
        { reason: "device_unknown" },
        { reason: "bad_signature" },
        { reason: "device_revoked" },
      ]);
      for (const value of sensitive) expect(serialized).not.toContain(value);
    } finally {
      warning.mockRestore();
    }
  });

  it("logs in with a device and updates last_seen_at", async () => {
    const registered = await registerDevice();
    const before = await pool!.query<{ last_seen_at: Date }>(
      "SELECT last_seen_at FROM devices WHERE device_id=$1",
      [registered.deviceId],
    );
    clock += 1_000;
    const loggedIn = await loginDevice(registered.device);
    expect(loggedIn.response.statusCode).toBe(200);
    expect(loggedIn.response.json().deviceId).toBe(registered.deviceId);
    const after = await pool!.query<{ last_seen_at: Date }>(
      "SELECT last_seen_at FROM devices WHERE device_id=$1",
      [registered.deviceId],
    );
    expect(after.rows[0]!.last_seen_at.getTime()).toBeGreaterThanOrEqual(
      before.rows[0]!.last_seen_at.getTime(),
    );
  });

  it("rejects unknown devices and device authentication from the identity key", async () => {
    const unknown = await loginDevice(generateDeviceKeys());
    expect(unknown.response.statusCode).toBe(401);
    const registered = await registerDevice();
    const challenge = await createChallenge();
    const wrong = await app.inject({
      method: "POST",
      url: "/auth/device/login",
      headers: { "x-forwarded-for": challenge.forwardedFor },
      payload: {
        challengeId: challenge.challengeId,
        deviceId: registered.deviceId,
        signature: bytesToHex(
          signAuth(
            keys.identity.privateKey,
            challenge.challengeId,
            challenge.challenge,
          ),
        ),
      },
    });
    expect(wrong.statusCode).toBe(401);
  });

  it("hides revoked status behind valid device signatures", async () => {
    const registered = await registerDevice();
    await pool!.query(
      "UPDATE devices SET revoked_at=now() WHERE device_id=$1",
      [registered.deviceId],
    );
    const validChallenge = await createChallenge();
    const valid = await app.inject({
      method: "POST",
      url: "/auth/device/login",
      headers: { "x-forwarded-for": validChallenge.forwardedFor },
      payload: {
        challengeId: validChallenge.challengeId,
        deviceId: registered.deviceId,
        signature: bytesToHex(
          signDeviceAuth(
            registered.device.privateKey,
            validChallenge.challengeId,
            validChallenge.challenge,
          ),
        ),
      },
    });
    expect(valid.statusCode).toBe(403);
    expect(valid.json()).toEqual({ error: "device_revoked" });
    const invalidChallenge = await createChallenge();
    const invalid = await app.inject({
      method: "POST",
      url: "/auth/device/login",
      headers: { "x-forwarded-for": invalidChallenge.forwardedFor },
      payload: {
        challengeId: invalidChallenge.challengeId,
        deviceId: registered.deviceId,
        signature: "00".repeat(64),
      },
    });
    expect(invalid.statusCode).toBe(401);
    const repeatedRegistrationChallenge = await createChallenge();
    const repeatedRegistration = await app.inject({
      method: "POST",
      url: "/auth/device/register",
      headers: {
        "x-forwarded-for": repeatedRegistrationChallenge.forwardedFor,
      },
      payload: {
        challengeId: repeatedRegistrationChallenge.challengeId,
        identityPublicKey,
        encryptionPublicKey,
        keyBindingSignature: bytesToHex(
          signKeyBinding(keys.identity.privateKey, keys.encryption.publicKey),
        ),
        devicePublicKey: bytesToHex(registered.device.publicKey),
        deviceLabel: registered.deviceLabel,
        signature: bytesToHex(
          signDeviceRegistration(
            keys.identity.privateKey,
            repeatedRegistrationChallenge.challengeId,
            repeatedRegistrationChallenge.challenge,
            registered.device.publicKey,
          ),
        ),
      },
    });
    expect(repeatedRegistration.statusCode).toBe(403);
  });

  it("allows active registration of the same key and updates only its label", async () => {
    const first = await registerDevice();
    const secondChallenge = await createChallenge();
    const secondLabel = encryptDeviceLabel({
      historyKey: keys.historyKey,
      deviceId: first.deviceId,
      browser: "Updated",
      os: "Updated OS",
    });
    const second = await app.inject({
      method: "POST",
      url: "/auth/device/register",
      headers: { "x-forwarded-for": secondChallenge.forwardedFor },
      payload: {
        challengeId: secondChallenge.challengeId,
        identityPublicKey,
        encryptionPublicKey,
        keyBindingSignature: bytesToHex(
          signKeyBinding(keys.identity.privateKey, keys.encryption.publicKey),
        ),
        devicePublicKey: bytesToHex(first.device.publicKey),
        deviceLabel: secondLabel,
        signature: bytesToHex(
          signDeviceRegistration(
            keys.identity.privateKey,
            secondChallenge.challengeId,
            secondChallenge.challenge,
            first.device.publicKey,
          ),
        ),
      },
    });
    expect(second.statusCode).toBe(200);
    expect(
      (
        await pool!.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM devices WHERE device_id=$1",
          [first.deviceId],
        )
      ).rows[0]!.count,
    ).toBe("1");
  });

  it("lists only the user's active devices with correct current flags", async () => {
    const deviceA = await createAccount();
    const deviceB = await registerDevice(deviceA.keys);
    expect(
      (await app.inject({ method: "GET", url: "/devices" })).statusCode,
    ).toBe(401);
    const listed = await app.inject({
      method: "GET",
      url: "/devices",
      headers: { authorization: `Bearer ${deviceA.response.json().token}` },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().devices).toHaveLength(2);
    expect(listed.json().devices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          deviceId: deviceA.deviceId,
          current: true,
        }),
        expect.objectContaining({
          deviceId: deviceB.deviceId,
          current: false,
        }),
      ]),
    );

    const accountB = await createAccount();
    const foreignDevice = await registerDevice(accountB.keys);
    const listedAfterOtherAccount = await app.inject({
      method: "GET",
      url: "/devices",
      headers: { authorization: `Bearer ${deviceA.response.json().token}` },
    });
    expect(listedAfterOtherAccount.json().devices).not.toContainEqual(
      expect.objectContaining({ deviceId: foreignDevice.deviceId }),
    );
    const foreignDelete = await app.inject({
      method: "DELETE",
      url: `/devices/${deviceA.deviceId}`,
      headers: {
        authorization: `Bearer ${foreignDevice.response.json().token}`,
      },
    });
    expect(foreignDelete.statusCode).toBe(404);
    expect(
      (
        await pool!.query<{ revoked_at: Date | null }>(
          "SELECT revoked_at FROM devices WHERE device_id=$1",
          [deviceA.deviceId],
        )
      ).rows[0]!.revoked_at,
    ).toBeNull();

    const ownDelete = await app.inject({
      method: "DELETE",
      url: `/devices/${deviceA.deviceId}`,
      headers: { authorization: `Bearer ${deviceB.response.json().token}` },
    });
    expect(ownDelete.statusCode).toBe(204);
    const afterDelete = await app.inject({
      method: "GET",
      url: "/devices",
      headers: { authorization: `Bearer ${deviceB.response.json().token}` },
    });
    expect(afterDelete.json().devices).toHaveLength(1);
    expect(afterDelete.json().devices[0].deviceId).toBe(deviceB.deviceId);
  });

  it("deletes a device, protects the current device and repeats as 204", async () => {
    const registered = await registerDevice();
    const otherDevice = await registerDevice();
    const current = await app.inject({
      method: "DELETE",
      url: `/devices/${registered.deviceId}`,
      headers: { authorization: `Bearer ${registered.response.json().token}` },
    });
    expect(current.statusCode).toBe(409);
    const deviceLogin = await loginDevice(registered.device);
    const deleted = await app.inject({
      method: "DELETE",
      url: `/devices/${registered.deviceId}`,
      headers: { authorization: `Bearer ${otherDevice.response.json().token}` },
    });
    expect(deleted.statusCode).toBe(204);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/me",
          headers: {
            authorization: `Bearer ${deviceLogin.response.json().token}`,
          },
        })
      ).statusCode,
    ).toBe(401);
    const repeated = await app.inject({
      method: "DELETE",
      url: `/devices/${registered.deviceId}`,
      headers: { authorization: `Bearer ${otherDevice.response.json().token}` },
    });
    expect(repeated.statusCode).toBe(204);
  });

  it("returns 400 for malformed device ids and 404 for unknown or foreign devices", async () => {
    const account = await createAccount();
    const bad = await app.inject({
      method: "DELETE",
      url: "/devices/not-a-device-id",
      headers: { authorization: `Bearer ${account.token}` },
    });
    expect(bad.statusCode).toBe(400);
    const unknown = await app.inject({
      method: "DELETE",
      url: `/devices/${"a".repeat(64)}`,
      headers: { authorization: `Bearer ${account.token}` },
    });
    expect(unknown.statusCode).toBe(404);
    const uppercase = await app.inject({
      method: "DELETE",
      url: `/devices/${"A".repeat(64)}`,
      headers: { authorization: `Bearer ${account.token}` },
    });
    expect(uppercase.statusCode).toBe(400);
  });

  it("revokes other devices while preserving the current session", async () => {
    const deviceA = await createAccount();
    const account1 = deviceA;
    const deviceB = await registerDevice(account1.keys);
    const deviceC = await registerDevice(account1.keys);
    const deviceD = await createAccount();
    const account2 = deviceD;
    const revoke = await app.inject({
      method: "POST",
      url: "/devices/revoke-others",
      headers: { authorization: `Bearer ${deviceC.response.json().token}` },
      payload: {},
    });
    expect(revoke.statusCode).toBe(200);
    expect(revoke.json()).toEqual({ revoked: 2 });

    for (const token of [
      deviceA.response.json().token,
      deviceB.response.json().token,
    ]) {
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/me",
            headers: { authorization: `Bearer ${token}` },
          })
        ).statusCode,
      ).toBe(401);
    }
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/me",
          headers: { authorization: `Bearer ${deviceC.response.json().token}` },
        })
      ).statusCode,
    ).toBe(200);
    expect((await loginDevice(deviceA.device)).response.statusCode).toBe(403);

    expect(
      (
        await app.inject({
          method: "GET",
          url: "/me",
          headers: { authorization: `Bearer ${deviceD.response.json().token}` },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/me",
          headers: { authorization: `Bearer ${account2.token}` },
        })
      ).statusCode,
    ).toBe(200);
    const account2Devices = await app.inject({
      method: "GET",
      url: "/devices",
      headers: { authorization: `Bearer ${deviceD.response.json().token}` },
    });
    expect(account2Devices.json().devices).toEqual([
      expect.objectContaining({ deviceId: deviceD.deviceId }),
    ]);
  });

  it("rejects revoke-others bodies that are not empty", async () => {
    const account = await createAccount();
    const response = await app.inject({
      method: "POST",
      url: "/devices/revoke-others",
      headers: { authorization: `Bearer ${account.token}` },
      payload: { unexpected: true },
    });
    expect(response.statusCode).toBe(400);
  });

  it("limits a user to twenty active devices and revokes the oldest", async () => {
    const account = await createAccount();
    const registeredDevices: Awaited<ReturnType<typeof registerDevice>>[] = [];
    for (let index = 0; index < 20; index++) {
      const registered = await registerDevice(account.keys);
      registeredDevices.push(registered);
      await pool!.query(
        "UPDATE devices SET last_seen_at=$2 WHERE device_id=$1",
        [registered.deviceId, new Date(Date.UTC(2020, 0, 1) + index * 1000)],
      );
    }
    const statuses = await pool!.query<{
      device_id: string;
      revoked_at: Date | null;
    }>("SELECT device_id, revoked_at FROM devices WHERE user_id=$1", [
      account.userId,
    ]);
    expect(statuses.rows).toHaveLength(21);
    expect(statuses.rows.filter((row) => row.revoked_at)).toEqual([
      expect.objectContaining({
        device_id: registeredDevices[0]!.deviceId,
      }),
    ]);
    expect(statuses.rows.filter((row) => row.revoked_at === null)).toHaveLength(
      20,
    );
    expect(
      statuses.rows.find(
        (row) => row.device_id === registeredDevices[19]!.deviceId,
      )!.revoked_at,
    ).toBeNull();
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/me",
          headers: {
            authorization: `Bearer ${registeredDevices[0]!.response.json().token}`,
          },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await loginDevice(registeredDevices[0]!.device)).response.statusCode,
    ).toBe(403);
  });

  it("prunes the oldest revoked device after registration when over 100", async () => {
    const account = await createAccount();
    let oldestDeviceId = "";
    const revokedAtBase = Date.UTC(2020, 0, 1);
    for (let index = 0; index < 101; index++) {
      const deviceId = (index + 1).toString(16).padStart(64, "0");
      if (index === 0) oldestDeviceId = deviceId;
      await pool!.query(
        `INSERT INTO devices(device_id,user_id,label_ciphertext,revoked_at)
         VALUES($1,$2,'dmFsaWQ=',$3)`,
        [deviceId, account.userId, new Date(revokedAtBase + index * 1000)],
      );
    }
    const registered = await registerDevice(account.keys);
    expect(registered.response.statusCode).toBe(200);
    const count = await pool!.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM devices WHERE user_id=$1 AND revoked_at IS NOT NULL",
      [account.userId],
    );
    expect(Number(count.rows[0]!.count)).toBe(100);
    const oldest = await pool!.query(
      "SELECT 1 FROM devices WHERE user_id=$1 AND device_id=$2",
      [account.userId, oldestDeviceId],
    );
    expect(oldest.rowCount).toBe(0);
  });

  async function callPair() {
    const a = await createAccount();
    const b = await createAccount();
    await pool!.query(
      "INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy) VALUES($1,$2,$3,'YQ==','YQ=='),($2,$1,$4,'YQ==','YQ==')",
      [a.userId, b.userId, randomId(), randomId()],
    );
    return { a, b };
  }
  function callFrame(
    kind: string,
    callId: string,
    to: string,
    counter: number,
    extra: Record<string, unknown> = {},
  ) {
    return {
      type: "call_signal",
      kind,
      callId,
      to,
      counter,
      sentAt: Date.now(),
      ciphertext: Buffer.from("signal").toString("base64"),
      ...extra,
    };
  }
  function fileFrame(
    kind: string,
    transferId: string,
    to: string,
    counter: number,
    extra: Record<string, unknown> = {},
  ) {
    return {
      type: "file_signal",
      kind,
      transferId,
      to,
      counter,
      sentAt: Date.now(),
      ciphertext: Buffer.from("signal").toString("base64"),
      ...extra,
    };
  }
  function fileFramesLeft(socket: WebSocket) {
    return (frameBuffers.get(socket) ?? []).filter((frame) =>
      ["file_signal", "file_closed", "file_failed"].includes(
        String(frame.type),
      ),
    );
  }
  async function barrier(socket: WebSocket) {
    socket.send(JSON.stringify({ type: "call_signal", kind: "nope" }));
    await nextFrame(
      socket,
      (frame) => frame.type === "error" && frame.code === "invalid_frame",
    );
  }
  function callFramesLeft(socket: WebSocket) {
    return (frameBuffers.get(socket) ?? []).filter((frame) =>
      ["call_signal", "call_taken", "call_ended", "call_failed"].includes(
        String(frame.type),
      ),
    );
  }
  async function sockets(pair: {
    a: Awaited<ReturnType<typeof createAccount>>;
    b: Awaited<ReturnType<typeof createAccount>>;
  }) {
    const url = await listen();
    return {
      a: (await connectAuth(pair.a.token, url)).socket,
      b: (await connectAuth(pair.b.token, url)).socket,
      url,
    };
  }
  it("forwards a call invite to every device of the callee and adds the sender id from the session", async () => {
    const pair = await callPair();
    const s = await sockets(pair);
    const b2 = (await connectAuth(pair.b.token, s.url)).socket;
    const id = randomId();
    const p1 = nextFrame(s.b, (f) => f.type === "call_signal");
    const p2 = nextFrame(b2, (f) => f.type === "call_signal");
    const frame = callFrame("invite", id, pair.b.userId, 0);
    sendFrame(s.a, frame);
    const expected = {
      type: "call_signal",
      kind: "invite",
      callId: id,
      from: pair.a.userId,
      counter: 0,
      sentAt: frame.sentAt,
      ciphertext: frame.ciphertext,
    };
    expect(await p1).toEqual(expected);
    expect(await p2).toEqual(expected);
  });
  it("refuses an invite without correspondence in both directions with not_allowed", async () => {
    const a = await createAccount(),
      b = await createAccount();
    await pool!.query(
      "INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy) VALUES($1,$2,$3,'YQ==','YQ==')",
      [a.userId, b.userId, randomId()],
    );
    const s = await sockets({ a, b });
    const id = randomId();
    const p = nextFrame(s.a, (f) => f.type === "call_failed");
    sendFrame(s.a, callFrame("invite", id, b.userId, 0));
    expect(await p).toMatchObject({ code: "not_allowed" });
    const reverse = nextFrame(s.b, (f) => f.type === "call_failed");
    sendFrame(s.b, callFrame("invite", id, a.userId, 0));
    expect(await reverse).toMatchObject({ code: "not_allowed" });
    await barrier(s.a);
    expect(callFramesLeft(s.a)).toEqual([]);
    await barrier(s.b);
    expect(callFramesLeft(s.b)).toEqual([]);
  });
  it("answers offline when the callee has no open connections", async () => {
    const p = await callPair();
    const a = (await connectAuth(p.a.token, await listen())).socket;
    const id = randomId();
    const r = nextFrame(a, (f) => f.type === "call_failed");
    sendFrame(a, callFrame("invite", id, p.b.userId, 0));
    expect(await r).toMatchObject({ code: "offline" });
  });
  it("answers self_call when calling yourself", async () => {
    const a = await createAccount();
    const s = (await connectAuth(a.token, await listen())).socket;
    const id = randomId();
    const r = nextFrame(s, (f) => f.type === "call_failed");
    sendFrame(s, callFrame("invite", id, a.userId, 0));
    expect(await r).toMatchObject({ code: "self_call" });
  });
  it("allows thirty invites per minute and answers rate_limited to the thirty-first", async () => {
    const p = await callPair(),
      s = await sockets(p);
    for (let i = 0; i < 31; i++) {
      const id = randomId();
      const r = nextFrame(i === 0 ? s.b : s.a, (f) =>
        i === 0 ? f.type === "call_signal" : f.type === "call_failed",
      );
      sendFrame(s.a, callFrame("invite", id, p.b.userId, i));
      const f = await r;
      if (i === 0) expect(f.type).toBe("call_signal");
      else expect(f.code).toBe(i < 30 ? "already_in_call" : "rate_limited");
    }
  });
  it("answers busy to a second caller while the callee is in a call", async () => {
    const p = await callPair(),
      c = await createAccount();
    await pool!.query(
      "INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy) VALUES($1,$2,$3,'YQ==','YQ=='),($2,$1,$4,'YQ==','YQ==')",
      [c.userId, p.b.userId, randomId(), randomId()],
    );
    const s = await sockets(p),
      cs = (await connectAuth(c.token, s.url)).socket;
    const id = randomId(),
      got = nextFrame(s.b, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 0));
    await got;
    const r = nextFrame(cs, (f) => f.type === "call_failed");
    sendFrame(cs, callFrame("invite", randomId(), p.b.userId, 0));
    expect(await r).toMatchObject({ code: "busy" });
    await barrier(s.b);
    expect(callFramesLeft(s.b)).toEqual([]);
  });
  it("forwards accept to the caller, tells other callee devices call_taken and routes ice only to the accepting device", async () => {
    const p = await callPair(),
      s = await sockets(p),
      b2 = (await connectAuth(p.b.token, s.url)).socket,
      id = randomId();
    const inv = nextFrame(s.b, (f) => f.type === "call_signal");
    const invB2 = nextFrame(b2, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 0));
    await Promise.all([inv, invB2]);
    const acc = nextFrame(s.a, (f) => f.type === "call_signal"),
      taken = nextFrame(b2, (f) => f.type === "call_taken");
    sendFrame(s.b, callFrame("accept", id, p.a.userId, 0));
    expect((await acc).kind).toBe("accept");
    expect(await taken).toMatchObject({ callId: id });
    await barrier(s.b);
    expect(callFramesLeft(s.b)).toEqual([]);
    const ice = nextFrame(s.b, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("ice", id, p.b.userId, 1));
    expect((await ice).kind).toBe("ice");
    await barrier(b2);
    expect(callFramesLeft(b2)).toEqual([]);
    const reverseIce = nextFrame(s.a, (f) => f.type === "call_signal");
    sendFrame(s.b, callFrame("ice", id, p.a.userId, 1));
    expect(await reverseIce).toMatchObject({
      type: "call_signal",
      kind: "ice",
      callId: id,
      from: p.b.userId,
      counter: 1,
    });
  });
  it("forwards reject to the caller and ends the ringing on other callee devices", async () => {
    const p = await callPair(),
      s = await sockets(p),
      b2 = (await connectAuth(p.b.token, s.url)).socket,
      id = randomId();
    const inv = nextFrame(s.b, (f) => f.type === "call_signal");
    const invB2 = nextFrame(b2, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 0));
    await Promise.all([inv, invB2]);
    const end = nextFrame(b2, (f) => f.type === "call_ended");
    const rej = nextFrame(s.a, (f) => f.type === "call_signal");
    sendFrame(s.b, callFrame("reject", id, p.a.userId, 0));
    expect((await rej).kind).toBe("reject");
    expect(await end).toMatchObject({ reason: "rejected" });
    await barrier(s.b);
    expect(callFramesLeft(s.b)).toEqual([]);
    const fresh1 = nextFrame(s.b, (f) => f.type === "call_signal");
    const fresh2 = nextFrame(b2, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", randomId(), p.b.userId, 1));
    await Promise.all([fresh1, fresh2]);
  });
  it("delivers cancel to every callee device and frees the call", async () => {
    const p = await callPair(),
      s = await sockets(p),
      b2 = (await connectAuth(p.b.token, s.url)).socket,
      id = randomId();
    const inv = nextFrame(s.b, (f) => f.type === "call_signal"),
      inv2 = nextFrame(b2, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 0));
    await Promise.all([inv, inv2]);
    const x = nextFrame(s.b, (f) => f.type === "call_signal"),
      y = nextFrame(b2, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("cancel", id, p.b.userId, 1));
    expect((await x).kind).toBe("cancel");
    expect((await y).kind).toBe("cancel");
    const failed = nextFrame(s.b, (f) => f.type === "call_failed");
    sendFrame(s.b, callFrame("accept", id, p.a.userId, 0));
    expect(await failed).toMatchObject({ code: "unknown_call" });
  });
  it("delivers end from the caller only to the accepting device and frees both users", async () => {
    const p = await callPair(),
      s = await sockets(p),
      b2 = (await connectAuth(p.b.token, s.url)).socket,
      id = randomId();
    const inv = nextFrame(s.b, (f) => f.type === "call_signal");
    const invB2 = nextFrame(b2, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 0));
    await Promise.all([inv, invB2]);
    const acc = nextFrame(s.a, (f) => f.type === "call_signal");
    sendFrame(s.b, callFrame("accept", id, p.a.userId, 0));
    await acc;
    expect(await nextFrame(b2, (f) => f.type === "call_taken")).toMatchObject({
      callId: id,
    });
    const e = nextFrame(s.b, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("end", id, p.b.userId, 1));
    expect((await e).kind).toBe("end");
    await barrier(b2);
    expect(callFramesLeft(b2)).toEqual([]);
    const fresh1 = nextFrame(s.b, (f) => f.type === "call_signal");
    const fresh2 = nextFrame(b2, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", randomId(), p.b.userId, 2));
    await Promise.all([fresh1, fresh2]);
  });
  it("reports invalid_time and stale_counter only to the sender and does not spend the counter", async () => {
    const p = await callPair(),
      s = await sockets(p),
      id = randomId();
    const inv = nextFrame(s.b, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 5));
    await inv;
    const acc = nextFrame(s.a, (f) => f.type === "call_signal");
    sendFrame(s.b, callFrame("accept", id, p.a.userId, 0));
    await acc;
    const st = nextFrame(s.a, (f) => f.type === "call_failed");
    sendFrame(s.a, callFrame("ice", id, p.b.userId, 5));
    expect(await st).toMatchObject({ code: "stale_counter" });
    const it = nextFrame(s.a, (f) => f.type === "call_failed");
    sendFrame(
      s.a,
      callFrame("ice", id, p.b.userId, 6, { sentAt: Date.now() - 120000 }),
    );
    expect(await it).toMatchObject({ code: "invalid_time" });
    await barrier(s.b);
    expect(callFramesLeft(s.b)).toEqual([]);
    const validIce = nextFrame(s.b, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("ice", id, p.b.userId, 6));
    expect(await validIce).toMatchObject({ kind: "ice", counter: 6 });
  });
  it("answers unknown_call to a stranger and for an unknown call id", async () => {
    const p = await callPair(),
      c = await createAccount(),
      s = await sockets(p),
      cs = (await connectAuth(c.token, s.url)).socket;
    const id = randomId();
    const incoming = nextFrame(s.b, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 0));
    await incoming;
    for (const kind of ["ice", "end", "accept"]) {
      const r = nextFrame(cs, (f) => f.type === "call_failed");
      sendFrame(cs, callFrame(kind, id, p.a.userId, 0));
      expect(await r).toMatchObject({ code: "unknown_call" });
    }
    const unknownCancel = nextFrame(s.a, (f) => f.type === "call_failed");
    sendFrame(s.a, callFrame("cancel", randomId(), p.b.userId, 0));
    expect(await unknownCancel).toMatchObject({ code: "unknown_call" });
    await barrier(s.a);
    expect(callFramesLeft(s.a)).toEqual([]);
    await barrier(s.b);
    expect(callFramesLeft(s.b)).toEqual([]);
  });
  it("accepts a ciphertext of 15100 characters and rejects malformed or oversized call_signal frames with invalid_frame", async () => {
    const p = await callPair(),
      s = await sockets(p),
      id = randomId();
    const big = callFrame("invite", id, p.b.userId, 0, {
        ciphertext: "A".repeat(15100),
      }),
      got = nextFrame(s.b, (f) => f.type === "call_signal");
    sendFrame(s.a, big);
    expect((await got).ciphertext).toBe(big.ciphertext);
    for (const bad of [
      callFrame("invite", randomId(), p.b.userId, 0, {
        ciphertext: "A".repeat(15104),
      }),
      { ...callFrame("invite", randomId(), p.b.userId, 0), from: p.a.userId },
      callFrame("busy", randomId(), p.b.userId, 0),
      callFrame("invite", "A".repeat(32), p.b.userId, 0),
      callFrame("invite", randomId().slice(1), p.b.userId, 0),
      callFrame("invite", randomId(), p.b.userId, -1),
      callFrame("invite", randomId(), p.b.userId, 1.5),
      callFrame("invite", randomId(), p.b.userId, 0, { sentAt: "bad" }),
      callFrame("invite", randomId(), p.b.userId, 0, { ciphertext: "" }),
      callFrame("invite", randomId(), p.b.userId, 0, {
        ciphertext: "not base64!",
      }),
      callFrame("invite", randomId(), "0", 0),
    ]) {
      const r = nextFrame(s.a, (f) => f.type === "error");
      sendFrame(s.a, bad);
      expect(await r).toMatchObject({ code: "invalid_frame" });
    }
    const padded = callFrame("invite", randomId(), p.b.userId, 0, {
      ciphertext: "A".repeat(15100),
    });
    const paddedResult = nextFrame(s.a, (f) => f.type === "error");
    s.a.send(JSON.stringify(padded) + " ".repeat(2000));
    expect(await paddedResult).toMatchObject({ code: "invalid_frame" });
  });
  it("ends the call for the caller when the accepting device closes", async () => {
    const p = await callPair(),
      s = await sockets(p),
      b2 = (await connectAuth(p.b.token, s.url)).socket,
      id = randomId();
    const inv = nextFrame(s.b, (f) => f.type === "call_signal");
    const invB2 = nextFrame(b2, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 0));
    await Promise.all([inv, invB2]);
    const acc = nextFrame(s.a, (f) => f.type === "call_signal");
    sendFrame(s.b, callFrame("accept", id, p.a.userId, 0));
    await acc;
    expect(await nextFrame(b2, (f) => f.type === "call_taken")).toMatchObject({
      callId: id,
    });
    const ended = nextFrame(s.a, (f) => f.type === "call_ended");
    s.b.close();
    expect(await ended).toMatchObject({ reason: "peer_offline" });
    await barrier(b2);
    expect(callFramesLeft(b2)).toEqual([]);
  });
  it("ends the ringing on every callee device when the caller's last socket closes", async () => {
    const p = await callPair(),
      s = await sockets(p),
      b2 = (await connectAuth(p.b.token, s.url)).socket,
      id = randomId();
    const x = nextFrame(s.b, (f) => f.type === "call_ended"),
      y = nextFrame(b2, (f) => f.type === "call_ended");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 0));
    await Promise.all([
      nextFrame(s.b, (f) => f.type === "call_signal"),
      nextFrame(b2, (f) => f.type === "call_signal"),
    ]);
    s.a.close();
    expect(await x).toMatchObject({ reason: "peer_offline" });
    expect(await y).toMatchObject({ reason: "peer_offline" });
  });
  it("keeps the call ringing when only one of two callee devices closes", async () => {
    const p = await callPair(),
      s = await sockets(p),
      b2 = (await connectAuth(p.b.token, s.url)).socket,
      id = randomId();
    const inv = nextFrame(s.b, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 0));
    await inv;
    b2.close();
    const acc = nextFrame(s.a, (f) => f.type === "call_signal");
    sendFrame(s.b, callFrame("accept", id, p.a.userId, 0));
    expect((await acc).kind).toBe("accept");
    await barrier(s.a);
    expect(callFramesLeft(s.a)).toEqual([]);
  });
  it("ends the call for the caller when the last callee device closes while ringing", async () => {
    const p = await callPair(),
      s = await sockets(p),
      id = randomId();
    const inv = nextFrame(s.b, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 0));
    await inv;
    const ended = nextFrame(s.a, (f) => f.type === "call_ended");
    s.b.close();
    expect(await ended).toMatchObject({ reason: "peer_offline" });
  });
  it("ends the call when the session of the accepting device is revoked", async () => {
    const p = await callPair(),
      s = await sockets(p),
      other = await registerDevice(p.b.keys),
      b2 = (await connectAuth(other.response.json().token, s.url)).socket,
      id = randomId();
    const inv = nextFrame(s.b, (f) => f.type === "call_signal");
    sendFrame(s.a, callFrame("invite", id, p.b.userId, 0));
    await inv;
    const acc = nextFrame(s.a, (f) => f.type === "call_signal");
    sendFrame(s.b, callFrame("accept", id, p.a.userId, 0));
    await acc;
    const ended = nextFrame(s.a, (f) => f.type === "call_ended");
    await app.inject({
      method: "DELETE",
      url: `/devices/${p.b.deviceId}`,
      headers: { authorization: `Bearer ${other.response.json().token}` },
    });
    expect(await ended).toMatchObject({ reason: "peer_offline" });
    b2.close();
  });
  async function resumeSockets(pair: Awaited<ReturnType<typeof callPair>>) {
    const url = await listen();
    return {
      url,
      a: (await connectAuth(pair.a.token, url)).socket,
      b: (await connectAuth(pair.b.token, url, { callResume: true })).socket,
    };
  }
  async function ringingToActive(
    pair: Awaited<ReturnType<typeof callPair>>,
    a: WebSocket,
    b: WebSocket,
    id: string,
  ) {
    const inv = nextFrame(b, (f) => f.type === "call_signal");
    sendFrame(a, callFrame("invite", id, pair.b.userId, 0));
    await inv;
    const acc = nextFrame(a, (f) => f.type === "call_signal");
    sendFrame(b, callFrame("accept", id, pair.a.userId, 0));
    await acc;
  }
  it("lets the accepting device resume an active call after reconnecting", async () => {
    const pair = await callPair();
    const { url, a, b: b1 } = await resumeSockets(pair);
    const id = randomId();
    await ringingToActive(pair, a, b1, id);
    b1.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const b2 = (await connectAuth(pair.b.token, url, { callResume: true }))
      .socket;
    const resumed = nextFrame(b2, (f) => f.type === "call_resumed");
    const peerResumed = nextFrame(a, (f) => f.type === "call_peer_resumed");
    sendFrame(b2, { type: "call_resume", callId: id });
    expect(await resumed).toMatchObject({ callId: id });
    expect(await peerResumed).toMatchObject({ callId: id });
    await barrier(a);
    expect(callFramesLeft(a)).toEqual([]);
    const ice = nextFrame(b2, (f) => f.type === "call_signal");
    sendFrame(a, callFrame("ice", id, pair.b.userId, 1));
    expect(await ice).toMatchObject({ kind: "ice", callId: id });
    const reverseIce = nextFrame(a, (f) => f.type === "call_signal");
    sendFrame(b2, callFrame("ice", id, pair.a.userId, 1));
    expect(await reverseIce).toMatchObject({
      kind: "ice",
      from: pair.b.userId,
    });
    await barrier(b2);
    expect(callFramesLeft(b2)).toEqual([]);
  });
  it("answers unknown_call when another device of the same user resumes the call", async () => {
    const pair = await callPair();
    const { url, a, b: b1 } = await resumeSockets(pair);
    const id = randomId();
    await ringingToActive(pair, a, b1, id);
    b1.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const other = await registerDevice(pair.b.keys);
    const b2 = (
      await connectAuth(other.response.json().token, url, { callResume: true })
    ).socket;
    const failed = nextFrame(b2, (f) => f.type === "call_failed");
    sendFrame(b2, { type: "call_resume", callId: id });
    expect(await failed).toMatchObject({ callId: id, code: "unknown_call" });
    await barrier(a);
    expect(callFramesLeft(a)).toEqual([]);
    b2.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const b3 = (await connectAuth(pair.b.token, url, { callResume: true }))
      .socket;
    const resumed = nextFrame(b3, (f) => f.type === "call_resumed");
    sendFrame(b3, { type: "call_resume", callId: id });
    expect(await resumed).toMatchObject({ callId: id });
  });
  it("ends the call at once when the device with callResume is revoked", async () => {
    const pair = await callPair();
    const { a, b } = await resumeSockets(pair);
    const other = await registerDevice(pair.b.keys);
    const id = randomId();
    await ringingToActive(pair, a, b, id);
    const ended = nextFrame(a, (f) => f.type === "call_ended");
    await app.inject({
      method: "DELETE",
      url: `/devices/${pair.b.deviceId}`,
      headers: { authorization: `Bearer ${other.response.json().token}` },
    });
    expect(await ended).toMatchObject({ callId: id, reason: "peer_offline" });
  });
  it("ends the call for the peer when a participant sends call_leave", async () => {
    const pair = await callPair();
    const { a, b } = await resumeSockets(pair);
    const id = randomId();
    await ringingToActive(pair, a, b, id);
    const invalid = nextFrame(b, (f) => f.type === "error");
    sendFrame(b, { type: "call_leave", callId: "not-a-call" });
    expect(await invalid).toMatchObject({ code: "invalid_frame" });
    const ended = nextFrame(a, (f) => f.type === "call_ended");
    sendFrame(b, { type: "call_leave", callId: id });
    expect(await ended).toMatchObject({ callId: id, reason: "peer_offline" });
    await barrier(b);
    expect(callFramesLeft(b)).toEqual([]);
  });
  it("honours call_leave sent right before the socket closes", async () => {
    const pair = await callPair();
    const { a, b } = await resumeSockets(pair);
    const id = randomId();
    await ringingToActive(pair, a, b, id);
    const ended = nextFrame(a, (f) => f.type === "call_ended");
    sendFrame(b, { type: "call_leave", callId: id });
    b.close();
    expect(await ended).toMatchObject({ callId: id, reason: "peer_offline" });
  });
  describe("file_signal", () => {
    it("offers to all recipient devices, pins the accepting device, and routes signals only there", async () => {
      const p = await callPair(),
        s = await sockets(p),
        b2 = (await connectAuth(p.b.token, s.url)).socket,
        transferId = randomId();
      const offer1 = nextFrame(s.b, (f) => f.type === "file_signal");
      const offer2 = nextFrame(b2, (f) => f.type === "file_signal");
      sendFrame(s.a, fileFrame("offer", transferId, p.b.userId, 0));
      expect(await offer1).toMatchObject({
        kind: "offer",
        transferId,
        from: p.a.userId,
      });
      expect(await offer2).toMatchObject({
        kind: "offer",
        transferId,
        from: p.a.userId,
      });

      const accepted = nextFrame(s.a, (f) => f.type === "file_signal");
      const answeredElsewhere = nextFrame(b2, (f) => f.type === "file_closed");
      sendFrame(s.b, fileFrame("accept", transferId, p.a.userId, 0));
      expect(await accepted).toMatchObject({
        kind: "accept",
        transferId,
        from: p.b.userId,
      });
      expect(await answeredElsewhere).toMatchObject({
        reason: "answered_elsewhere",
      });

      const pinned = nextFrame(s.b, (f) => f.type === "file_signal");
      sendFrame(s.a, fileFrame("signal", transferId, p.b.userId, 1));
      expect(await pinned).toMatchObject({
        kind: "signal",
        transferId,
        from: p.a.userId,
      });
      await barrier(b2);
      expect(fileFramesLeft(b2)).toEqual([]);
    });

    it("refuses an offer without two-way correspondence", async () => {
      const a = await createAccount(),
        b = await createAccount();
      await pool!.query(
        "INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy) VALUES($1,$2,$3,'YQ==','YQ==')",
        [a.userId, b.userId, randomId()],
      );
      const s = await sockets({ a, b }),
        transferId = randomId();
      const failed = nextFrame(s.a, (f) => f.type === "file_failed");
      sendFrame(s.a, fileFrame("offer", transferId, b.userId, 0));
      expect(await failed).toMatchObject({ transferId, code: "not_allowed" });
      await barrier(s.b);
      expect(fileFramesLeft(s.b)).toEqual([]);
    });

    it("closes the transfer for the recipient when the sender disconnects", async () => {
      const p = await callPair(),
        s = await sockets(p),
        transferId = randomId();
      const offered = nextFrame(s.b, (f) => f.type === "file_signal");
      sendFrame(s.a, fileFrame("offer", transferId, p.b.userId, 0));
      await offered;
      const closed = nextFrame(s.b, (f) => f.type === "file_closed");
      s.a.close();
      expect(await closed).toMatchObject({
        transferId,
        reason: "disconnected",
      });
    });

    it("rejects oversized ciphertext and extra frame fields", async () => {
      const p = await callPair(),
        s = await sockets(p);
      for (const bad of [
        fileFrame("offer", randomId(), p.b.userId, 0, {
          ciphertext: "A".repeat(15104),
        }),
        { ...fileFrame("offer", randomId(), p.b.userId, 0), unexpected: true },
      ]) {
        const invalid = nextFrame(s.a, (f) => f.type === "error");
        sendFrame(s.a, bad);
        expect(await invalid).toMatchObject({ code: "invalid_frame" });
      }
    });
  });

  describe("push subscriptions", () => {
    const vapid = {
      publicKey: Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString(
        "base64url",
      ),
      privateKey: randomBytes(32).toString("base64url"),
      subject: "mailto:test@example.com",
    };
    let pushApp: Awaited<ReturnType<typeof buildApp>>;
    beforeAll(async () => {
      pushApp = await buildApp({
        databaseUrl: databaseUrl!,
        trustProxy: true,
        vapid,
      });
    });
    beforeEach(async () => {
      await pool!.query("DELETE FROM push_subscriptions");
    });
    afterAll(async () => {
      await pushApp?.close();
    });
    let pushRequestIp = 1;
    const endpoint = () => "https://fcm.googleapis.com/send/" + randomUUID();
    const payload = (
      url = endpoint(),
      overrides: Record<string, unknown> = {},
    ) => ({
      endpoint: url,
      keys: { p256dh: "B".repeat(65), auth: "C".repeat(22) },
      lang: "en",
      ...overrides,
    });
    const auth = (token: string, extra: Record<string, string> = {}) => ({
      authorization: "Bearer " + token,
      ...extra,
    });
    async function save(
      target: Awaited<ReturnType<typeof buildApp>>,
      token: string,
      body: Record<string, unknown>,
      forwardedFor = "203.0." +
        Math.floor(pushRequestIp / 250) +
        "." +
        ((pushRequestIp++ % 250) + 1),
    ) {
      return await target.inject({
        method: "PUT",
        url: "/push/subscription",
        headers: auth(token, { "x-forwarded-for": forwardedFor }),
        payload: body,
      });
    }
    it("requires authentication for push config", async () => {
      expect(
        (await app.inject({ method: "GET", url: "/push/config" })).statusCode,
      ).toBe(401);
    });
    it("reports push as disabled without VAPID keys", async () => {
      const a = await createAccount();
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/push/config",
            headers: auth(a.token),
          })
        ).json(),
      ).toEqual({ enabled: false });
    });
    it("returns only the public key when push is enabled", async () => {
      const a = await createAccount();
      const response = await pushApp.inject({
        method: "GET",
        url: "/push/config",
        headers: auth(a.token),
      });
      expect(response.json()).toEqual({
        enabled: true,
        publicKey: vapid.publicKey,
      });
      expect(Object.keys(response.json()).sort()).toEqual([
        "enabled",
        "publicKey",
      ]);
      expect(response.body).not.toContain(vapid.privateKey);
      expect(response.body).not.toContain(vapid.subject);
    });
    it("stores a push subscription for the current device", async () => {
      const a = await createAccount(),
        body = payload();
      expect((await save(pushApp, a.token, body)).statusCode).toBe(204);
      const row = await pool!.query(
        "SELECT device_id,user_id,endpoint,p256dh,auth,lang FROM push_subscriptions WHERE device_id=$1",
        [a.deviceId],
      );
      expect(row.rows[0]).toEqual({
        device_id: a.deviceId,
        user_id: a.userId,
        endpoint: body.endpoint,
        p256dh: body.keys.p256dh,
        auth: body.keys.auth,
        lang: body.lang,
      });
    });
    it("updates the subscription of the same device", async () => {
      const a = await createAccount(),
        first = payload();
      await save(pushApp, a.token, first);
      const second = payload(undefined, {
        lang: "uk",
        keys: { p256dh: "D".repeat(65), auth: "E".repeat(22) },
      });
      expect((await save(pushApp, a.token, second)).statusCode).toBe(204);
      const rows = await pool!.query(
        "SELECT endpoint,p256dh,auth,lang FROM push_subscriptions WHERE device_id=$1",
        [a.deviceId],
      );
      expect(rows.rows).toEqual([
        {
          endpoint: second.endpoint,
          p256dh: second.keys.p256dh,
          auth: second.keys.auth,
          lang: "uk",
        },
      ]);
    });
    it("moves an endpoint from another device", async () => {
      const a = await createAccount(),
        b = await createAccount(),
        body = payload();
      await save(pushApp, a.token, body);
      expect((await save(pushApp, b.token, body)).statusCode).toBe(204);
      const rows = await pool!.query(
        "SELECT device_id FROM push_subscriptions WHERE endpoint=$1",
        [body.endpoint],
      );
      expect(rows.rows).toEqual([{ device_id: b.deviceId }]);
    });
    it("rejects invalid subscription bodies", async () => {
      const a = await createAccount(),
        valid = payload();
      const bad = [
        payload("https://evil.example/"),
        payload("http://fcm.googleapis.com/a"),
        { endpoint: valid.endpoint, lang: "en" },
        payload(undefined, { keys: { p256dh: "!", auth: "C" } }),
        payload(undefined, { keys: { p256dh: "B", auth: "C".repeat(65) } }),
        payload(undefined, { lang: "de" }),
        { ...valid, extra: true },
        payload("https://fcm.googleapis.com/" + "a".repeat(2050)),
      ];
      for (const body of bad) {
        const response = await save(pushApp, a.token, body);
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: "invalid_request" });
      }
      expect(
        (
          await pool!.query(
            "SELECT count(*)::int AS count FROM push_subscriptions",
          )
        ).rows[0].count,
      ).toBe(0);
    });
    it("rejects subscription changes without a token", async () => {
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/push/subscription",
            payload: payload(),
          })
        ).statusCode,
      ).toBe(401);
    });
    it("rejects subscriptions from a session without a device", async () => {
      const a = await createAccount(),
        token = await insertDevicelessSession(a.userId);
      const response = await save(pushApp, token, payload());
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: "unauthorized" });
    });
    it("refuses a subscription from a revoked device", async () => {
      const a = await createAccount();
      await pool!.query(
        "UPDATE devices SET revoked_at=now() WHERE device_id=$1",
        [a.deviceId],
      );
      const response = await save(pushApp, a.token, payload());
      expect(response.statusCode).toBe(401);
      expect(
        (
          await pool!.query(
            "SELECT count(*)::int AS count FROM push_subscriptions",
          )
        ).rows[0].count,
      ).toBe(0);
    });
    it("rejects subscriptions when push is disabled", async () => {
      const a = await createAccount(),
        response = await save(app, a.token, payload());
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: "push_unavailable" });
      expect(
        (
          await pool!.query(
            "SELECT count(*)::int AS count FROM push_subscriptions",
          )
        ).rows[0].count,
      ).toBe(0);
    });
    it("deletes only the current device subscription", async () => {
      const a = await createAccount(),
        b = await createAccount();
      await save(pushApp, a.token, payload());
      await save(pushApp, b.token, payload());
      const del = () =>
        pushApp.inject({
          method: "DELETE",
          url: "/push/subscription",
          headers: auth(a.token),
        });
      expect((await del()).statusCode).toBe(204);
      expect((await del()).statusCode).toBe(204);
      expect(
        (await pool!.query("SELECT device_id FROM push_subscriptions")).rows,
      ).toEqual([{ device_id: b.deviceId }]);
    });
    it("rejects subscription removal without a token", async () => {
      expect(
        (await pushApp.inject({ method: "DELETE", url: "/push/subscription" }))
          .statusCode,
      ).toBe(401);
    });
    it("removes the subscription on logout", async () => {
      const a = await createAccount();
      await save(pushApp, a.token, payload());
      expect(
        (
          await pushApp.inject({
            method: "POST",
            url: "/auth/logout",
            headers: auth(a.token),
            payload: {},
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (
          await pool!.query(
            "SELECT count(*)::int AS count FROM push_subscriptions WHERE device_id=$1",
            [a.deviceId],
          )
        ).rows[0].count,
      ).toBe(0);
    });
    it("removes the subscription when another device is revoked", async () => {
      const a = await createAccount(),
        other = await registerDevice(a.keys);
      await save(pushApp, a.token, payload());
      await pool!.query(
        "INSERT INTO push_subscriptions(device_id,user_id,endpoint,p256dh,auth,lang) VALUES($1,$2,$3,'B','C','en')",
        [other.deviceId, a.userId, endpoint()],
      );
      expect(
        (
          await pushApp.inject({
            method: "DELETE",
            url: "/devices/" + other.deviceId,
            headers: auth(a.token),
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (
          await pool!.query(
            "SELECT device_id FROM push_subscriptions WHERE user_id=$1",
            [a.userId],
          )
        ).rows,
      ).toEqual([{ device_id: a.deviceId }]);
    });
    it("removes other subscriptions on revoke-others", async () => {
      const a = await createAccount(),
        other = await registerDevice(a.keys);
      await save(pushApp, a.token, payload());
      await pool!.query(
        "INSERT INTO push_subscriptions(device_id,user_id,endpoint,p256dh,auth,lang) VALUES($1,$2,$3,'B','C','en')",
        [other.deviceId, a.userId, endpoint()],
      );
      expect(
        (
          await pushApp.inject({
            method: "POST",
            url: "/devices/revoke-others",
            headers: auth(a.token),
            payload: {},
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await pool!.query(
            "SELECT device_id FROM push_subscriptions WHERE user_id=$1",
            [a.userId],
          )
        ).rows,
      ).toEqual([{ device_id: a.deviceId }]);
    });
    it("cascades subscription removal with the device and user rows", async () => {
      const a = await createAccount(),
        b = await createAccount();
      await pool!.query(
        "INSERT INTO push_subscriptions(device_id,user_id,endpoint,p256dh,auth,lang) VALUES($1,$2,$3,'B','C','en'),($4,$5,$6,'B','C','en')",
        [a.deviceId, a.userId, endpoint(), b.deviceId, b.userId, endpoint()],
      );
      await pool!.query("DELETE FROM devices WHERE device_id=$1", [a.deviceId]);
      await pool!.query("DELETE FROM users WHERE id=$1", [b.userId]);
      expect(
        (
          await pool!.query(
            "SELECT count(*)::int AS count FROM push_subscriptions",
          )
        ).rows[0].count,
      ).toBe(0);
    });
    it("limits subscription changes", async () => {
      const a = await createAccount();
      const forwardedFor = "198.19.0.1";
      for (let i = 0; i < 31; i++) {
        const r = await save(pushApp, a.token, payload(), forwardedFor);
        expect(r.statusCode).toBe(i < 30 ? 204 : 429);
        if (i === 30) expect(r.json()).toEqual({ error: "rate_limited" });
      }
    });
  });
  suite("push delivery", () => {
    const vapid = {
      publicKey: Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString(
        "base64url",
      ),
      privateKey: randomBytes(32).toString("base64url"),
      subject: "mailto:test@example.com",
    };
    let deliveryApp: Awaited<ReturnType<typeof buildApp>>;
    let calls: Array<{
      subscription: unknown;
      payload: string;
      options: unknown;
    }> = [];
    let behavior:
      ((...args: [unknown, string, unknown]) => Promise<unknown>) | undefined;
    const endpointFor = () => "https://fcm.googleapis.com/send/" + randomUUID();
    beforeAll(async () => {
      deliveryApp = await buildApp({
        databaseUrl: databaseUrl!,
        trustProxy: true,
        vapid,
        now: () => clock,
        pushSend: async (subscription, body, options) => {
          calls.push({ subscription, payload: body, options });
          return behavior ? behavior(subscription, body, options) : undefined;
        },
      });
    });
    beforeEach(async () => {
      calls = [];
      behavior = undefined;
      await pool!.query("DELETE FROM push_subscriptions");
    });
    afterEach(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    afterAll(async () => {
      await deliveryApp?.close();
    });
    async function subscribe(
      userId: string,
      deviceId: string,
      endpoint = endpointFor(),
      lang = "uk",
    ) {
      await pool!.query(
        "INSERT INTO push_subscriptions(device_id,user_id,endpoint,p256dh,auth,lang) VALUES($1,$2,$3,$4,$5,$6)",
        [deviceId, userId, endpoint, "B".repeat(65), "C".repeat(22), lang],
      );
      return endpoint;
    }
    async function socket(token: string) {
      if (!deliveryApp.server.listening)
        await deliveryApp.listen({ port: 0, host: "127.0.0.1" });
      const address = deliveryApp.server.address();
      const url =
        "ws://127.0.0.1:" +
        (typeof address === "object" && address ? address.port : 0) +
        "/ws";
      return (await connectAuth(token, url)).socket;
    }
    async function send(
      sender: { token: string },
      recipientId: string,
      clientMsgId = randomId(),
      recipientWs?: WebSocket,
    ) {
      const senderWs = await socket(sender.token);
      const sent = nextFrame(senderWs, (f) => f.type === "sent");
      const message = recipientWs
        ? nextFrame(recipientWs, (f) => f.type === "message")
        : undefined;
      sendFrame(senderWs, payload(recipientId, clientMsgId));
      const sentFrame = await sent;
      const messageFrame = message ? await message : undefined;
      senderWs.close();
      return { sentFrame, messageFrame };
    }
    async function waitCalls(count: number) {
      const deadline = Date.now() + 1500;
      while (calls.length < count && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    async function pair() {
      const sender = await createAccount();
      const recipient = await createAccount();
      const endpoint = await subscribe(recipient.userId, recipient.deviceId);
      return { sender, recipient, endpoint };
    }
    async function callPairWithSubscription(subscribed = true) {
      const sender = await createAccount();
      const recipient = await createAccount();
      await pool!.query(
        "INSERT INTO messages(sender_id,recipient_id,client_msg_id,ciphertext,sender_copy) VALUES($1,$2,$3,'YQ==','YQ=='),($2,$1,$4,'YQ==','YQ==')",
        [sender.userId, recipient.userId, randomId(), randomId()],
      );
      const endpoint = subscribed
        ? await subscribe(recipient.userId, recipient.deviceId)
        : undefined;
      return { sender, recipient, endpoint };
    }
    function callSignal(
      kind: "invite" | "ice" | "accept" | "cancel",
      callId: string,
      to: string,
      counter: number,
    ) {
      return {
        type: "call_signal",
        kind,
        callId,
        to,
        counter,
        sentAt: Date.now(),
        ciphertext: Buffer.from(`signal-${counter}`).toString("base64"),
      };
    }
    it("rings an offline subscribed callee, buffers invite and ice, and stops pushes on accept", async () => {
      const { sender, recipient, endpoint } = await callPairWithSubscription();
      const senderWs = await socket(sender.token);
      const callId = randomId();
      sendFrame(senderWs, callSignal("invite", callId, recipient.userId, 0));
      await waitCalls(1);
      expect(calls[0]!.subscription).toMatchObject({ endpoint });
      expect(JSON.parse(calls[0]!.payload)).toEqual({
        v: 1,
        kind: "call",
        lang: "uk",
      });
      expect(calls[0]!.options).toMatchObject({
        TTL: 60,
        topic: "call",
        urgency: "high",
      });
      sendFrame(senderWs, callSignal("ice", callId, recipient.userId, 1));
      const recipientWs = await socket(recipient.token);
      const bufferedInvite = await nextFrame(
        recipientWs,
        (frame) => frame.type === "call_signal" && frame.kind === "invite",
      );
      const bufferedIce = await nextFrame(
        recipientWs,
        (frame) => frame.type === "call_signal" && frame.kind === "ice",
      );
      expect(bufferedInvite.callId).toBe(callId);
      expect(bufferedIce.callId).toBe(callId);
      const accepted = nextFrame(
        senderWs,
        (frame) => frame.type === "call_signal" && frame.kind === "accept",
      );
      sendFrame(recipientWs, callSignal("accept", callId, sender.userId, 0));
      await accepted;
      const callEndDeadline = Date.now() + 1_500;
      while (
        !calls.some((call) => JSON.parse(call.payload).kind === "call_end") &&
        Date.now() < callEndDeadline
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      await new Promise((resolve) => setTimeout(resolve, 50));
      const callEnds = calls.filter(
        (call) => JSON.parse(call.payload).kind === "call_end",
      );
      expect(callEnds).toHaveLength(1);
      expect(JSON.parse(callEnds[0]!.payload)).toEqual({
        v: 1,
        kind: "call_end",
        lang: "uk",
        missed: false,
      });
      expect(callEnds[0]!.subscription).toMatchObject({ endpoint });
      senderWs.close();
      recipientWs.close();
    });

    it("replays ringing invite and ice once to a second recipient socket", async () => {
      const { sender, recipient } = await callPairWithSubscription();
      const senderWs = await socket(sender.token);
      const firstRecipientWs = await socket(recipient.token);
      const callId = randomId();
      sendFrame(senderWs, callSignal("invite", callId, recipient.userId, 0));
      const liveInvite = nextFrame(
        firstRecipientWs,
        (frame) => frame.type === "call_signal" && frame.kind === "invite",
      );
      expect((await liveInvite).callId).toBe(callId);
      sendFrame(senderWs, callSignal("ice", callId, recipient.userId, 1));
      const liveIce = nextFrame(
        firstRecipientWs,
        (frame) => frame.type === "call_signal" && frame.kind === "ice",
      );
      expect((await liveIce).callId).toBe(callId);

      const secondRecipientWs = await socket(recipient.token);
      const replayedInvite = nextFrame(
        secondRecipientWs,
        (frame) => frame.type === "call_signal" && frame.kind === "invite",
      );
      const replayedIce = nextFrame(
        secondRecipientWs,
        (frame) => frame.type === "call_signal" && frame.kind === "ice",
      );
      expect((await replayedInvite).callId).toBe(callId);
      expect((await replayedIce).callId).toBe(callId);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(callFramesLeft(secondRecipientWs)).toEqual([]);
      const accepted = nextFrame(
        senderWs,
        (frame) => frame.type === "call_signal" && frame.kind === "accept",
      );
      sendFrame(
        secondRecipientWs,
        callSignal("accept", callId, sender.userId, 0),
      );
      await accepted;
      senderWs.close();
      firstRecipientWs.close();
      secondRecipientWs.close();
    });

    it("keeps a hidden subscribed call ringing through close and reconnect", async () => {
      const { sender, recipient } = await callPairWithSubscription();
      const senderWs = await socket(sender.token);
      const hiddenWs = await socket(recipient.token);
      sendFrame(hiddenWs, { type: "visibility", visible: false });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const callId = randomId();
      const incoming = nextFrame(
        hiddenWs,
        (frame) => frame.type === "call_signal" && frame.kind === "invite",
      );
      sendFrame(senderWs, callSignal("invite", callId, recipient.userId, 0));
      expect((await incoming).callId).toBe(callId);
      await waitCalls(1);
      hiddenWs.close();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(
        (frameBuffers.get(senderWs) ?? []).some(
          (frame) => frame.type === "peer_offline",
        ),
      ).toBe(false);
      await waitCalls(2);

      const reconnectedWs = await socket(recipient.token);
      const replayedInvite = await nextFrame(
        reconnectedWs,
        (frame) => frame.type === "call_signal" && frame.kind === "invite",
      );
      expect(replayedInvite.callId).toBe(callId);
      const accepted = nextFrame(
        senderWs,
        (frame) => frame.type === "call_signal" && frame.kind === "accept",
      );
      sendFrame(reconnectedWs, callSignal("accept", callId, sender.userId, 0));
      await accepted;
      senderWs.close();
      reconnectedWs.close();
    });

    it("sends missed call_end after cancel and does not replay the buffered invite", async () => {
      const { sender, recipient, endpoint } = await callPairWithSubscription();
      const senderWs = await socket(sender.token);
      const callId = randomId();
      sendFrame(senderWs, callSignal("invite", callId, recipient.userId, 0));
      await waitCalls(1);
      sendFrame(senderWs, callSignal("ice", callId, recipient.userId, 1));
      sendFrame(senderWs, callSignal("cancel", callId, recipient.userId, 2));
      const callEndDeadline = Date.now() + 1_500;
      while (
        !calls.some((call) => JSON.parse(call.payload).kind === "call_end") &&
        Date.now() < callEndDeadline
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      const callEnd = calls.find(
        (call) => JSON.parse(call.payload).kind === "call_end",
      );
      expect(JSON.parse(callEnd!.payload)).toEqual({
        v: 1,
        kind: "call_end",
        lang: "uk",
        missed: true,
      });
      const recipientWs = await socket(recipient.token);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(callFramesLeft(recipientWs)).toEqual([]);
      expect(calls[1]!.subscription).toMatchObject({ endpoint });
      senderWs.close();
      recipientWs.close();
    });

    it("keeps offline recipients without subscriptions on the existing offline path", async () => {
      const { sender, recipient } = await callPairWithSubscription(false);
      const senderWs = await socket(sender.token);
      const failed = nextFrame(
        senderWs,
        (frame) => frame.type === "call_failed",
      );
      sendFrame(
        senderWs,
        callSignal("invite", randomId(), recipient.userId, 0),
      );
      expect(await failed).toMatchObject({ code: "offline" });
      expect(calls).toEqual([]);
      senderWs.close();
    });

    it("sends call push in addition to the invite for a hidden connected tab", async () => {
      const { sender, recipient, endpoint } = await callPairWithSubscription();
      const senderWs = await socket(sender.token);
      const recipientWs = await socket(recipient.token);
      sendFrame(recipientWs, { type: "visibility", visible: false });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const callId = randomId();
      const incoming = nextFrame(
        recipientWs,
        (frame) => frame.type === "call_signal" && frame.kind === "invite",
      );
      sendFrame(senderWs, callSignal("invite", callId, recipient.userId, 0));
      expect((await incoming).callId).toBe(callId);
      await waitCalls(1);
      expect(calls[0]!.subscription).toMatchObject({ endpoint });
      expect(JSON.parse(calls[0]!.payload)).toEqual({
        v: 1,
        kind: "call",
        lang: "uk",
      });
      sendFrame(senderWs, callSignal("cancel", callId, recipient.userId, 1));
      await waitCalls(2);
      senderWs.close();
      recipientWs.close();
    });
    it("sends a generic push to a subscribed device without a visible tab", async () => {
      const { sender, recipient, endpoint } = await pair();
      await send(sender, recipient.userId);
      await waitCalls(1);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.subscription).toEqual({
        endpoint,
        keys: { p256dh: "B".repeat(65), auth: "C".repeat(22) },
      });
      expect(JSON.parse(calls[0]!.payload)).toEqual({
        v: 1,
        kind: "message",
        lang: "uk",
      });
      expect(calls[0]!.payload).not.toContain(sender.userId);
      expect(calls[0]!.options).toEqual({
        TTL: 86400,
        topic: "msg",
        urgency: "normal",
        timeout: 10000,
      });
    });
    it("does not push when the device has a visible tab", async () => {
      const { sender, recipient } = await pair();
      const ws = await socket(recipient.token);
      await send(sender, recipient.userId, randomId(), ws);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls).toHaveLength(0);
      ws.close();
    });
    it("pushes when the connected tab reports it is hidden", async () => {
      const { sender, recipient } = await pair();
      const ws = await socket(recipient.token);
      sendFrame(ws, { type: "visibility", visible: false });
      await send(sender, recipient.userId, randomId(), ws);
      await waitCalls(1);
      expect(calls).toHaveLength(1);
      sendFrame(ws, { type: "visibility", visible: true });
      clock += 21_000;
      await send(sender, recipient.userId, randomId(), ws);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls).toHaveLength(1);
      ws.close();
    });
    it("decides visibility per device", async () => {
      const { sender, recipient } = await pair();
      const other = await registerDevice(recipient.keys);
      const logged = await loginDevice(other.device);
      const otherEndpoint = await subscribe(recipient.userId, other.deviceId);
      const visible = await socket(recipient.token);
      const hidden = await socket(logged.response.json().token);
      sendFrame(hidden, { type: "visibility", visible: false });
      await send(sender, recipient.userId, randomId(), visible);
      await waitCalls(1);
      expect(
        calls.map((c) => (c.subscription as { endpoint: string }).endpoint),
      ).toEqual([otherEndpoint]);
      visible.close();
      hidden.close();
    });
    it("does not push for messages to yourself", async () => {
      const self = await createAccount();
      await subscribe(self.userId, self.deviceId);
      await send(self, self.userId);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls).toHaveLength(0);
    });
    it("does not push to the sender's own devices", async () => {
      const { sender, recipient } = await pair();
      await subscribe(sender.userId, sender.deviceId);
      await send(sender, recipient.userId);
      await waitCalls(1);
      expect(calls).toHaveLength(1);
      expect(
        (calls[0]!.subscription as { endpoint: string }).endpoint,
      ).not.toBe(
        (
          await pool!.query(
            "SELECT endpoint FROM push_subscriptions WHERE user_id=$1",
            [sender.userId],
          )
        ).rows[0]?.endpoint,
      );
    });
    it("does not push for a retried duplicate", async () => {
      const { sender, recipient } = await pair();
      const id = randomId();
      await send(sender, recipient.userId, id);
      await waitCalls(1);
      clock += 21_000;
      await send(sender, recipient.userId, id);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls).toHaveLength(1);
    });
    it("does not push for edits and deletions", async () => {
      const { sender, recipient } = await pair();
      const clientMsgId = randomId();
      await send(sender, recipient.userId, clientMsgId);
      await waitCalls(1);
      clock += 21_000;
      const id = (
        await pool!.query<{ id: string }>(
          "SELECT id FROM messages WHERE sender_id=$1 AND client_msg_id=$2",
          [sender.userId, clientMsgId],
        )
      ).rows[0]!.id;
      await deliveryApp.inject({
        method: "PUT",
        url: "/messages/" + id,
        headers: { authorization: "Bearer " + sender.token },
        payload: {
          ciphertext: Buffer.from("edit").toString("base64"),
          senderCopy: Buffer.from("copy").toString("base64"),
        },
      });
      await deliveryApp.inject({
        method: "DELETE",
        url: "/messages/" + id,
        headers: { authorization: "Bearer " + sender.token },
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls).toHaveLength(1);
    });
    it("does not push to revoked devices", async () => {
      const { sender, recipient } = await pair();
      await pool!.query(
        "UPDATE devices SET revoked_at=now() WHERE device_id=$1",
        [recipient.deviceId],
      );
      await pool!.query(
        "INSERT INTO push_subscriptions(device_id,user_id,endpoint,p256dh,auth,lang) VALUES($1,$2,$3,'B','C','en')",
        [recipient.deviceId, recipient.userId, endpointFor()],
      );
      await send(sender, recipient.userId);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls).toHaveLength(0);
    });
    it("allows a burst of messages as separate pushes", async () => {
      const { sender, recipient } = await pair();
      await send(sender, recipient.userId);
      await send(sender, recipient.userId);
      await send(sender, recipient.userId);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls).toHaveLength(3);
    });
    it("limits pushes per device within a minute", async () => {
      const { sender, recipient } = await pair();
      for (let i = 0; i < 10; i++) await send(sender, recipient.userId);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls).toHaveLength(10);
      await send(sender, recipient.userId);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls).toHaveLength(10);
      clock += 60_000;
      await send(sender, recipient.userId);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls).toHaveLength(11);
    });
    it("removes a subscription the push service reports as gone", async () => {
      for (const statusCode of [404, 410]) {
        const { sender, recipient } = await pair();
        behavior = async () => {
          throw Object.assign(new Error("private"), { statusCode });
        };
        await send(sender, recipient.userId);
        const deadline = Date.now() + 1500;
        while (
          Date.now() < deadline &&
          (
            await pool!.query(
              "SELECT 1 FROM push_subscriptions WHERE device_id=$1",
              [recipient.deviceId],
            )
          ).rowCount
        )
          await new Promise((resolve) => setTimeout(resolve, 10));
        expect(
          (
            await pool!.query(
              "SELECT 1 FROM push_subscriptions WHERE device_id=$1",
              [recipient.deviceId],
            )
          ).rowCount,
        ).toBe(0);
      }
    });
    it("keeps the subscription and still delivers when the push service fails", async () => {
      for (const error of [
        Object.assign(new Error("private"), { statusCode: 500 }),
        new Error("private"),
      ]) {
        const { sender, recipient } = await pair();
        const callCount = calls.length;
        behavior = async () => {
          throw error;
        };
        const senderWs = await socket(sender.token);
        const sent = nextFrame(senderWs, (f) => f.type === "sent");
        sendFrame(senderWs, payload(recipient.userId));
        expect((await sent).type).toBe("sent");
        await waitCalls(callCount + 1);
        expect(
          (
            await pool!.query(
              "SELECT 1 FROM push_subscriptions WHERE device_id=$1",
              [recipient.deviceId],
            )
          ).rowCount,
        ).toBe(1);
        senderWs.close();
        const recipientWs = await socket(recipient.token);
        const mailboxMessage = nextFrame(
          recipientWs,
          (f) => f.type === "message",
        );
        expect((await mailboxMessage).type).toBe("message");
        recipientWs.close();
      }
    });
    it("does not remove a re-subscribed device after a stale failure", async () => {
      const { sender, recipient } = await pair();
      const replacement = endpointFor();
      behavior = async () => {
        await pool!.query(
          "UPDATE push_subscriptions SET endpoint=$2 WHERE device_id=$1",
          [recipient.deviceId, replacement],
        );
        throw Object.assign(new Error("private"), { statusCode: 410 });
      };
      await send(sender, recipient.userId);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        (
          await pool!.query(
            "SELECT endpoint FROM push_subscriptions WHERE device_id=$1",
            [recipient.deviceId],
          )
        ).rows[0]?.endpoint,
      ).toBe(replacement);
    });
    it("does not wait for push delivery", async () => {
      const { sender, recipient } = await pair();
      const ws = await socket(recipient.token);
      sendFrame(ws, { type: "visibility", visible: false });
      await new Promise((resolve) => setTimeout(resolve, 50));
      behavior = () => new Promise(() => {});
      const result = await send(sender, recipient.userId, randomId(), ws);
      expect(result.messageFrame?.type).toBe("message");
      expect(result.sentFrame.type).toBe("sent");
      await waitCalls(1);
      expect(calls).toHaveLength(1);
      ws.close();
    });
    it("ignores the visibility frame with an invalid shape", async () => {
      const { sender, recipient } = await pair();
      const ws = await socket(recipient.token);
      for (const frame of [
        { type: "visibility" },
        { type: "visibility", visible: "yes" },
        { type: "visibility", visible: true, extra: 1 },
      ]) {
        const error = nextFrame(ws, (f) => f.type === "error");
        sendFrame(ws, frame);
        expect((await error).code).toBe("invalid_frame");
      }
      sendFrame(ws, { type: "visibility", visible: true });
      await send(sender, recipient.userId, randomId(), ws);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls).toHaveLength(0);
      ws.close();
    });
    it("does not push when VAPID is disabled", async () => {
      const disabled = await buildApp({
        databaseUrl: databaseUrl!,
        vapid: null,
        trustProxy: true,
        pushSend: async (subscription, body, options) => {
          calls.push({ subscription, payload: body, options });
        },
      });
      try {
        const sender = await createAccount();
        const recipient = await createAccount();
        await pool!.query(
          "INSERT INTO push_subscriptions(device_id,user_id,endpoint,p256dh,auth,lang) VALUES($1,$2,$3,'B','C','en')",
          [recipient.deviceId, recipient.userId, endpointFor()],
        );
        if (!disabled.server.listening)
          await disabled.listen({ port: 0, host: "127.0.0.1" });
        const address = disabled.server.address();
        const url =
          "ws://127.0.0.1:" +
          (typeof address === "object" && address ? address.port : 0) +
          "/ws";
        const ws = (await connectAuth(sender.token, url)).socket;
        const sent = nextFrame(ws, (f) => f.type === "sent");
        sendFrame(ws, payload(recipient.userId));
        expect((await sent).type).toBe("sent");
        expect(calls).toHaveLength(0);
        ws.close();
      } finally {
        await disabled.close();
      }
    });
  });
});
