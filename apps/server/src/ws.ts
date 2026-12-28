import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import type { Pool } from "pg";
import WebSocket from "ws";
import { z } from "zod";
import { createMessageHub, type MessageRow } from "./messages.js";
import {
  createCallRegistry,
  type CallFrame,
  type CallDelivery,
} from "./calls.js";
import { createFileRegistry, type FileFrame, type FileEvent } from "./files.js";
import { MAX_CONVERSATIONS } from "@messages/shared";
import type { PushNotifier } from "./push.js";

const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;
const HEARTBEAT_RESPONSE_INTERVAL_MS = 4_000;
let nextCallEndpoint = 0;
const sendSchema = z
  .object({
    type: z.literal("send"),
    clientMsgId: z.string().regex(/^[0-9a-f]{32}$/u),
    to: z.string().regex(/^[0-9a-f]{64}$/u),
    ciphertext: z
      .string()
      .regex(
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u,
      ),
    senderCopy: z
      .string()
      .regex(
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u,
      ),
  })
  .strict();
const ackSchema = z
  .object({
    type: z.literal("ack"),
    ids: z.array(z.string().uuid()).max(200),
  })
  .strict();
const pingSchema = z.object({ type: z.literal("ping") }).strict();
const readSchema = z
  .object({
    type: z.literal("read"),
    peerId: z.string().regex(/^[0-9a-f]{64}$/u),
    upToSeq: z
      .string()
      .regex(/^\d{1,19}$/u)
      .refine((value) => {
        try {
          return BigInt(value) <= 9223372036854775807n;
        } catch {
          return false;
        }
      }),
  })
  .strict();
const presenceSubscribeSchema = z
  .object({
    type: z.literal("presence_subscribe"),
    peerIds: z
      .array(z.string().regex(/^[0-9a-f]{64}$/u))
      .max(MAX_CONVERSATIONS),
  })
  .strict();
const visibilitySchema = z
  .object({ type: z.literal("visibility"), visible: z.boolean() })
  .strict();
const sequenceValueSchema = z
  .string()
  .regex(/^\d{1,19}$/u)
  .refine((value) => BigInt(value) <= 9223372036854775807n);
const userIdSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const callSignalSchema = z
  .object({
    type: z.literal("call_signal"),
    kind: z.enum(["invite", "accept", "reject", "cancel", "end", "ice"]),
    callId: z.string().regex(/^[0-9a-f]{32}$/u),
    to: userIdSchema,
    counter: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    sentAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    ciphertext: z
      .string()
      .regex(
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u,
      ),
  })
  .strict();
const fileSignalSchema = z
  .object({
    type: z.literal("file_signal"),
    kind: z.enum(["offer", "accept", "reject", "cancel", "signal", "done"]),
    transferId: z.string().regex(/^[0-9a-f]{32}$/u),
    to: userIdSchema,
    counter: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    sentAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    ciphertext: z
      .string()
      .regex(
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u,
      ),
  })
  .strict();
const callIdSchema = z.string().regex(/^[0-9a-f]{32}$/u);
const callResumeSchema = z
  .object({ type: z.literal("call_resume"), callId: callIdSchema })
  .strict();
const callLeaveSchema = z
  .object({ type: z.literal("call_leave"), callId: callIdSchema })
  .strict();
export const contactsUpdatedSchema = z
  .object({
    type: z.literal("contacts_updated"),
    version: sequenceValueSchema,
  })
  .strict();
export const profileUpdatedSchema = z
  .object({
    type: z.literal("profile_updated"),
    owner: userIdSchema,
    version: sequenceValueSchema,
  })
  .strict();
export const conversationClearedSchema = z
  .object({
    type: z.literal("conversation_cleared"),
    peerId: userIdSchema,
    clearedBeforeSeq: sequenceValueSchema,
    hidden: z.boolean().default(false),
  })
  .strict();
export const messageDeletedSchema = z
  .object({
    type: z.literal("message_deleted"),
    id: z.string().uuid(),
    from: userIdSchema,
    to: userIdSchema,
    seq: sequenceValueSchema,
    changeSeq: sequenceValueSchema,
  })
  .strict();
export const messagesHiddenSchema = z
  .object({
    type: z.literal("messages_hidden"),
    ids: z.array(z.string().uuid()).min(1).max(100),
    changeSeq: sequenceValueSchema,
  })
  .strict();
export const messagesErasedSchema = z
  .object({
    type: z.literal("messages_erased"),
    from: userIdSchema,
    to: userIdSchema,
    upToSeq: sequenceValueSchema,
    changeSeq: sequenceValueSchema,
  })
  .strict();
export const messageUpdatedSchema = z
  .object({
    type: z.literal("message_updated"),
    id: z.string().uuid(),
    from: userIdSchema,
    to: userIdSchema,
    seq: sequenceValueSchema,
    changeSeq: sequenceValueSchema,
    payload: z
      .string()
      .regex(
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u,
      ),
  })
  .strict();

type Connection = {
  socket: WebSocket;
  userId: string;
  deviceId: string | null;
  tokenHash: string;
  alive: boolean;
  visible: boolean;
  peerIds: Set<string>;
  endpoint: string;
  resumeKey?: string;
};
type WsOptions = {
  origins: string[];
  authTimeoutMs?: number;
  batchSize?: number;
  maxConnectionsPerUser?: number;
  maxPayload?: number;
  push?: PushNotifier;
};

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function decodeBase64Size(value: string): number {
  const bytes = Buffer.from(value, "base64");
  return bytes.toString("base64") === value ? bytes.length : -1;
}

function clientMsgIdFromFrame(frame: unknown): string | undefined {
  if (
    frame &&
    typeof frame === "object" &&
    "clientMsgId" in frame &&
    typeof frame.clientMsgId === "string"
  ) {
    return frame.clientMsgId;
  }
  return undefined;
}

function clientMsgIdFromData(
  data: WebSocket.RawData,
  isBinary: boolean,
): string | undefined {
  if (isBinary) return undefined;
  try {
    return clientMsgIdFromFrame(JSON.parse(data.toString()));
  } catch {
    return undefined;
  }
}

function isCallLeaveFrame(data: WebSocket.RawData, isBinary: boolean) {
  if (isBinary) return false;
  try {
    return callLeaveSchema.safeParse(JSON.parse(data.toString())).success;
  } catch {
    return false;
  }
}

function errorFrame(socket: WebSocket, code: string, clientMsgId?: string) {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(
    JSON.stringify({
      type: "error",
      code,
      ...(clientMsgId ? { clientMsgId } : {}),
    }),
  );
}

export async function registerWebSocket(
  app: FastifyInstance,
  pool: Pool,
  options: WsOptions,
): Promise<ReturnType<typeof createMessageHub>> {
  const maxPayload = options.maxPayload ?? 256 * 1024;
  const batchSize = options.batchSize ?? 200;
  const maxConnections = options.maxConnectionsPerUser ?? 5;
  const hub = createMessageHub(pool, batchSize);
  const calls = createCallRegistry({
    onRingingEnd: ({ callId, reason }) => {
      void Promise.resolve()
        .then(() => options.push?.stopCallRinging(callId, reason))
        .catch((error: unknown) =>
          app.log.error(
            { errorType: error instanceof Error ? error.name : typeof error },
            "Call push shutdown failed",
          ),
        );
    },
  });
  const files = createFileRegistry();
  const connections = new Set<Connection>();
  const perUser = new Map<string, Set<Connection>>();
  const perToken = new Map<string, Set<Connection>>();
  function deliverCalls(
    deliveries: CallDelivery[],
    forwardContext?: CallFrame,
  ) {
    for (const delivery of deliveries) {
      const message = delivery.message;
      const frame =
        message.type === "forward"
          ? forwardContext && { type: "call_signal", ...forwardContext }
          : message.type === "call_taken"
            ? { type: "call_taken", callId: message.callId }
            : message.type === "call_resumed"
              ? { type: "call_resumed", callId: message.callId }
              : message.type === "call_peer_resumed"
                ? { type: "call_peer_resumed", callId: message.callId }
                : {
                    type: "call_ended",
                    callId: message.callId,
                    reason: message.reason,
                  };
      if (!frame) continue;
      for (const target of perUser.get(delivery.userId) ?? []) {
        if (
          delivery.endpoint !== undefined &&
          target.endpoint !== delivery.endpoint
        )
          continue;
        if (
          delivery.exceptEndpoint !== undefined &&
          target.endpoint === delivery.exceptEndpoint
        )
          continue;
        if (target.socket.readyState !== WebSocket.OPEN) continue;
        try {
          target.socket.send(JSON.stringify(frame));
        } catch {
          /* one broken socket must not block other deliveries */
        }
      }
    }
  }
  function deliverFiles(events: FileEvent[]) {
    for (const event of events) {
      const frame =
        event.type === "closed"
          ? {
              type: "file_closed",
              transferId: event.transferId,
              reason: event.reason,
            }
          : event.frame && {
              type: "file_signal",
              kind: event.frame.kind,
              transferId: event.frame.transferId,
              from: event.frame.from,
              counter: event.frame.counter,
              sentAt: event.frame.sentAt,
              ciphertext: event.frame.ciphertext,
            };
      if (!frame) continue;
      for (const target of perUser.get(event.userId) ?? [])
        if (
          (!event.endpoint || target.endpoint === event.endpoint) &&
          target.socket.readyState === WebSocket.OPEN
        )
          target.socket.send(JSON.stringify(frame));
    }
  }
  const readWindows = new Map<string, number[]>();
  const presenceWindows = new Map<string, number[]>();
  const lastSeenWrites = new Map<string, number>();
  const appWithWsState = app as FastifyInstance & {
    getWebSocketMemoryState?: () => {
      users: number;
      readWindows: number;
      subscribedConnections: number;
    };
  };
  if (process.env.NODE_ENV === "test") {
    appWithWsState.getWebSocketMemoryState = () => ({
      users: perUser.size,
      readWindows: readWindows.size,
      subscribedConnections: [...connections].filter(
        (connection) => connection.peerIds.size > 0,
      ).length,
    });
  }

  type PresenceTarget = { connection: Connection; peerId: string };

  async function getPresenceVisibility(
    targets: PresenceTarget[],
  ): Promise<Map<string, boolean>> {
    if (!targets.length) return new Map();
    const result = await pool.query<{
      viewer_id: string;
      peer_id: string;
      allowed: boolean;
    }>(
      `SELECT pairs.viewer_id, pairs.peer_id,
              (pairs.viewer_id <> pairs.peer_id
               AND EXISTS(SELECT 1 FROM messages m WHERE m.sender_id=pairs.viewer_id AND m.recipient_id=pairs.peer_id)
               AND EXISTS(SELECT 1 FROM messages m WHERE m.sender_id=pairs.peer_id AND m.recipient_id=pairs.viewer_id)) AS allowed
       FROM unnest($1::text[], $2::text[]) AS pairs(viewer_id, peer_id)`,
      [
        targets.map(({ connection }) => connection.userId),
        targets.map(({ peerId }) => peerId),
      ],
    );
    return new Map(
      result.rows.map((row) => [
        `${row.viewer_id}:${row.peer_id}`,
        row.allowed,
      ]),
    );
  }

  async function sendPresenceStatuses(
    targets: PresenceTarget[],
    omitHidden = false,
  ) {
    if (!targets.length) return;
    const visibility = await getPresenceVisibility(targets);
    const offlineVisibleIds = [
      ...new Set(
        targets
          .filter(
            ({ connection, peerId }) =>
              visibility.get(`${connection.userId}:${peerId}`) &&
              (perUser.get(peerId)?.size ?? 0) === 0,
          )
          .map(({ peerId }) => peerId),
      ),
    ];
    const seenRows = offlineVisibleIds.length
      ? await pool.query<{ user_id: string; last_seen_at: Date }>(
          "SELECT user_id, last_seen_at FROM presence WHERE user_id=ANY($1::text[])",
          [offlineVisibleIds],
        )
      : { rows: [] as Array<{ user_id: string; last_seen_at: Date }> };
    const lastSeen = new Map(
      seenRows.rows.map((row) => [row.user_id, row.last_seen_at.toISOString()]),
    );
    const byConnection = new Map<
      Connection,
      Array<{ peerId: string; online: boolean; lastSeenAt: string | null }>
    >();
    for (const { connection, peerId } of targets) {
      const allowed = visibility.get(`${connection.userId}:${peerId}`) ?? false;
      if (omitHidden && !allowed) continue;
      const online = allowed && (perUser.get(peerId)?.size ?? 0) > 0;
      const presences = byConnection.get(connection) ?? [];
      presences.push({
        peerId,
        online,
        lastSeenAt: allowed && !online ? (lastSeen.get(peerId) ?? null) : null,
      });
      byConnection.set(connection, presences);
    }
    for (const [connection, presences] of byConnection) {
      if (connection.socket.readyState === WebSocket.OPEN)
        connection.socket.send(JSON.stringify({ type: "presence", presences }));
    }
  }

  async function publishPresence(userId: string): Promise<void> {
    const targets = [...connections]
      .filter((subscriber) => subscriber.peerIds.has(userId))
      .map((connection) => ({ connection, peerId: userId }));
    await sendPresenceStatuses(targets, true);
  }

  async function notifyNewlyVisiblePair(firstId: string, secondId: string) {
    const targets: PresenceTarget[] = [];
    for (const connection of connections) {
      if (connection.userId === firstId && connection.peerIds.has(secondId))
        targets.push({ connection, peerId: secondId });
      else if (
        connection.userId === secondId &&
        connection.peerIds.has(firstId)
      )
        targets.push({ connection, peerId: firstId });
    }
    await sendPresenceStatuses(targets, true);
  }

  async function persistLastSeen(userId: string): Promise<string> {
    const online = (perUser.get(userId)?.size ?? 0) > 0;
    if (online) lastSeenWrites.set(userId, Date.now());
    const result = await pool.query<{ last_seen_at: Date }>(
      `INSERT INTO presence(user_id,last_seen_at) VALUES($1,now())
       ON CONFLICT(user_id) DO UPDATE SET last_seen_at=now()
       RETURNING last_seen_at`,
      [userId],
    );
    if (!online) lastSeenWrites.delete(userId);
    return result.rows[0]!.last_seen_at.toISOString();
  }

  async function persistDeviceLastSeen(deviceId: string): Promise<void> {
    await pool.query(
      "UPDATE devices SET last_seen_at=now() WHERE device_id=$1",
      [deviceId],
    );
  }

  function remove(connection: Connection, revoked = false) {
    const firstRemoval = connections.delete(connection);
    connection.peerIds.clear();
    hub.unregister(connection.socket, connection.userId);
    const userSockets = perUser.get(connection.userId);
    userSockets?.delete(connection);
    if (userSockets?.size === 0) {
      perUser.delete(connection.userId);
      readWindows.delete(connection.userId);
      presenceWindows.delete(connection.userId);
      void persistLastSeen(connection.userId)
        .then(async () => {
          if ((perUser.get(connection!.userId)?.size ?? 0) === 0)
            await publishPresence(connection!.userId);
        })
        .catch((error: unknown) =>
          app.log.error(
            { errorType: error instanceof Error ? error.name : typeof error },
            "Presence update failed",
          ),
        );
    }
    if (firstRemoval) {
      deliverFiles(
        files.endpointClosed({
          userId: connection.userId,
          endpoint: connection.endpoint,
        }),
      );
      try {
        deliverCalls(
          calls.endpointClosed({
            endpoint: connection.endpoint,
            userId: connection.userId,
            userHasOtherEndpoints:
              (perUser.get(connection.userId)?.size ?? 0) > 0,
            revoked,
          }),
        );
      } catch (error) {
        app.log.error(
          { errorType: error instanceof Error ? error.name : typeof error },
          "Call cleanup failed",
        );
      }
    }
    if (connection.deviceId) {
      void persistDeviceLastSeen(connection.deviceId).catch((error: unknown) =>
        app.log.error(
          {
            errorType: error instanceof Error ? error.name : typeof error,
          },
          "Device last seen update failed",
        ),
      );
    }
    const tokenSockets = perToken.get(connection.tokenHash);
    tokenSockets?.delete(connection);
    if (tokenSockets?.size === 0) perToken.delete(connection.tokenHash);
  }

  function closeToken(tokenHashValue: string) {
    for (const connection of perToken.get(tokenHashValue) ?? []) {
      if (connection.socket.readyState === WebSocket.OPEN) {
        try {
          connection.socket.send(JSON.stringify({ type: "session_ended" }));
        } catch {
          // Closing the revoked session must not depend on notification delivery.
        }
      }
      connection.socket.close(4401, "session logged out");
      remove(connection, true);
    }
  }
  app.addHook("onClose", async () => {
    options.push?.stopAll();
    const userIds = [...perUser.keys()];
    for (const connection of connections) {
      connection.peerIds.clear();
      connection.socket.terminate();
    }
    connections.clear();
    perUser.clear();
    perToken.clear();
    lastSeenWrites.clear();
    await Promise.all(
      userIds.map((userId) =>
        persistLastSeen(userId).catch((error: unknown) => {
          app.log.error(
            { errorType: error instanceof Error ? error.name : typeof error },
            "Could not persist presence during shutdown",
          );
        }),
      ),
    );
  });

  await app.register(websocket, {
    options: { maxPayload, perMessageDeflate: false },
  });
  app.get(
    "/ws",
    {
      websocket: true,
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      preValidation: async (request: FastifyRequest, reply: FastifyReply) => {
        const origin = request.headers.origin;
        if (origin && !options.origins.includes(origin)) {
          return reply.code(403).send({ error: "origin_forbidden" });
        }
      },
    },
    (socket) => {
      let connection: Connection | undefined;
      let authenticated = false;
      let closed = false;
      let lastWindow = Date.now();
      let frameCount = 0;
      let frameQueue: Promise<void> = Promise.resolve();
      let lastHeartbeatResponseAt = 0;

      const authTimer = setTimeout(() => {
        if (!authenticated && !closed) {
          closed = true;
          socket.close(4401, "authentication required");
        }
      }, options.authTimeoutMs ?? 5000);
      authTimer.unref();

      socket.on("pong", () => {
        if (connection) connection.alive = true;
      });
      socket.on("close", () => {
        closed = true;
        clearTimeout(authTimer);
        if (connection) remove(connection);
      });
      socket.on("error", () => {
        closed = true;
      });

      async function processFrame(
        data: WebSocket.RawData,
        isBinary: boolean,
      ): Promise<void> {
        const socketGone = closed || socket.readyState !== WebSocket.OPEN;
        if (socketGone && !(authenticated && isCallLeaveFrame(data, isBinary)))
          return;

        const now = Date.now();
        if (now - lastWindow >= 10_000) {
          lastWindow = now;
          frameCount = 0;
        }
        frameCount += 1;
        if (frameCount > 120) {
          closed = true;
          socket.close(4429, "frame rate limit exceeded");
          return;
        }

        if (isBinary) {
          if (authenticated) errorFrame(socket, "invalid_frame");
          else {
            closed = true;
            socket.close(4401, "authentication required");
          }
          return;
        }

        let frame: unknown;
        try {
          frame = JSON.parse(data.toString());
        } catch {
          if (authenticated) errorFrame(socket, "invalid_frame");
          else {
            closed = true;
            socket.close(4401, "authentication required");
          }
          return;
        }
        const frameClientMsgId = clientMsgIdFromFrame(frame);

        if (
          !authenticated &&
          frame &&
          typeof frame === "object" &&
          (frame as { type?: unknown }).type === "ping" &&
          pingSchema.safeParse(frame).success
        )
          return;

        try {
          if (!authenticated) {
            if (
              !frame ||
              typeof frame !== "object" ||
              (frame as { type?: string }).type !== "auth" ||
              typeof (frame as { token?: unknown }).token !== "string" ||
              !tokenPattern.test((frame as { token: string }).token)
            ) {
              closed = true;
              socket.close(4401, "authentication required");
              return;
            }
            const token = (frame as { token: string }).token;
            const hash = tokenHash(token);
            const callResume =
              (frame as { callResume?: unknown }).callResume === true;
            const result = await pool.query<{
              user_id: string;
              device_id: string | null;
            }>(
              "SELECT user_id, device_id FROM sessions WHERE token_hash=$1 AND device_id IS NOT NULL AND expires_at > now()",
              [hash],
            );
            if (closed || socket.readyState !== WebSocket.OPEN) return;
            if (!result.rowCount) {
              closed = true;
              if (socket.readyState === WebSocket.OPEN) {
                try {
                  socket.send(JSON.stringify({ type: "session_ended" }));
                } catch {
                  // Closing an invalid session must not depend on notification delivery.
                }
              }
              socket.close(4401, "invalid token");
              return;
            }
            const userId = result.rows[0].user_id;
            const deviceId = result.rows[0].device_id;
            const userConnections =
              perUser.get(userId) ?? new Set<Connection>();
            if (userConnections.size >= maxConnections) {
              closed = true;
              socket.close(4401, "connection limit");
              return;
            }
            authenticated = true;
            clearTimeout(authTimer);
            connection = {
              socket,
              userId,
              deviceId,
              tokenHash: hash,
              alive: true,
              visible: true,
              peerIds: new Set(),
              endpoint: String(++nextCallEndpoint),
              resumeKey: callResume ? (deviceId ?? hash) : undefined,
            };
            const wasOnline = userConnections.size > 0;
            connections.add(connection);
            hub.register(socket, userId);
            userConnections.add(connection);
            perUser.set(userId, userConnections);
            const tokenConnections =
              perToken.get(hash) ?? new Set<Connection>();
            tokenConnections.add(connection);
            perToken.set(hash, tokenConnections);
            if (deviceId) {
              void persistDeviceLastSeen(deviceId).catch((error: unknown) =>
                app.log.error(
                  {
                    errorType:
                      error instanceof Error ? error.name : typeof error,
                  },
                  "Device last seen update failed",
                ),
              );
            }
            if (!wasOnline) {
              await persistLastSeen(userId);
              try {
                await publishPresence(userId);
              } catch (error) {
                app.log.error(
                  {
                    errorType:
                      error instanceof Error ? error.name : typeof error,
                  },
                  "Presence update failed",
                );
              }
            }
            socket.send(JSON.stringify({ type: "auth_ok", userId }));
            if (socket.readyState === WebSocket.OPEN) {
              for (const pendingFrame of calls.pendingFramesFor(userId)) {
                try {
                  socket.send(
                    JSON.stringify({ type: "call_signal", ...pendingFrame }),
                  );
                } catch {
                  break;
                }
                if (socket.readyState !== WebSocket.OPEN) break;
              }
            }
            await hub.sendMailbox(socket, userId);
            return;
          }

          if (
            !frame ||
            typeof frame !== "object" ||
            typeof (frame as { type?: unknown }).type !== "string"
          ) {
            errorFrame(socket, "invalid_frame");
            return;
          }

          const type = (frame as { type: string }).type;
          if (type === "ping") {
            const parsed = pingSchema.safeParse(frame);
            if (!parsed.success) {
              errorFrame(socket, "invalid_frame");
              return;
            }
            const time = Date.now();
            if (
              lastHeartbeatResponseAt &&
              time - lastHeartbeatResponseAt < HEARTBEAT_RESPONSE_INTERVAL_MS
            )
              return;
            lastHeartbeatResponseAt = time;
            socket.send(JSON.stringify({ type: "pong" }));
            return;
          }
          if (type === "visibility") {
            const parsed = visibilitySchema.safeParse(frame);
            if (!parsed.success) {
              errorFrame(socket, "invalid_frame");
              return;
            }
            connection!.visible = parsed.data.visible;
            return;
          }
          if (type === "presence_subscribe") {
            const parsed = presenceSubscribeSchema.safeParse(frame);
            if (!parsed.success) {
              errorFrame(socket, "invalid_frame");
              return;
            }
            const time = Date.now();
            const recent = (
              presenceWindows.get(connection!.userId) ?? []
            ).filter((at) => time - at < 60_000);
            if (recent.length >= 30) {
              presenceWindows.set(connection!.userId, recent);
              errorFrame(socket, "rate_limited");
              return;
            }
            recent.push(time);
            presenceWindows.set(connection!.userId, recent);
            connection!.peerIds = new Set(parsed.data.peerIds);
            await sendPresenceStatuses(
              parsed.data.peerIds.map((peerId) => ({
                connection: connection!,
                peerId,
              })),
            );
            return;
          }
          if (type === "read") {
            const parsed = readSchema.safeParse(frame);
            if (!parsed.success) {
              errorFrame(socket, "invalid_frame");
              return;
            }
            const time = Date.now();
            const recent = (readWindows.get(connection!.userId) ?? []).filter(
              (at) => time - at < 60_000,
            );
            if (recent.length >= 30) {
              readWindows.set(connection!.userId, recent);
              return;
            }
            recent.push(time);
            readWindows.set(connection!.userId, recent);
            const maximum = await pool.query<{ seq: string }>(
              `SELECT max(seq::bigint)::text AS seq FROM messages WHERE sender_id=$1 AND recipient_id=$2`,
              [parsed.data.peerId, connection!.userId],
            );
            if (!maximum.rows[0]?.seq) return;
            const clamped =
              BigInt(parsed.data.upToSeq) > BigInt(maximum.rows[0].seq)
                ? maximum.rows[0].seq
                : parsed.data.upToSeq;
            const updated = await pool.query<{ read_up_to_seq: string }>(
              `INSERT INTO read_markers(reader_id, peer_id, read_up_to_seq)
               VALUES($1,$2,$3::bigint)
               ON CONFLICT(reader_id, peer_id) DO UPDATE
                 SET read_up_to_seq=GREATEST(read_markers.read_up_to_seq, EXCLUDED.read_up_to_seq), updated_at=now()
                 WHERE read_markers.read_up_to_seq < EXCLUDED.read_up_to_seq
               RETURNING read_up_to_seq::text`,
              [connection!.userId, parsed.data.peerId, clamped],
            );
            if (updated.rowCount)
              hub.sendToUser(parsed.data.peerId, {
                type: "read",
                from: connection!.userId,
                upToSeq: updated.rows[0]!.read_up_to_seq,
                readAt: new Date(time).toISOString(),
              });
            return;
          }
          if (type === "send") {
            const parsed = sendSchema.safeParse(frame);
            const clientMsgId = clientMsgIdFromFrame(frame);
            if (
              !parsed.success ||
              decodeBase64Size(parsed.data?.ciphertext ?? "") <= 0 ||
              decodeBase64Size(parsed.data?.ciphertext ?? "") > 64 * 1024 ||
              decodeBase64Size(parsed.data?.senderCopy ?? "") <= 0 ||
              decodeBase64Size(parsed.data?.senderCopy ?? "") > 64 * 1024
            ) {
              errorFrame(socket, "invalid_frame", clientMsgId);
              return;
            }
            const input = parsed.data;
            const recipient = await pool.query(
              "SELECT 1 FROM users WHERE id=$1",
              [input.to],
            );
            if (!recipient.rowCount) {
              errorFrame(socket, "recipient_not_found", input.clientMsgId);
              return;
            }
            const visibilityBefore = await getPresenceVisibility([
              { connection: connection!, peerId: input.to },
            ]);
            const wasVisible =
              visibilityBefore.get(`${connection!.userId}:${input.to}`) ??
              false;

            const inserted = await pool.query<MessageRow>(
              `INSERT INTO messages(sender_id, recipient_id, client_msg_id, ciphertext, sender_copy)
               VALUES($1,$2,$3,$4,$5)
               ON CONFLICT(sender_id, client_msg_id) DO NOTHING
               RETURNING id, seq::text AS seq, sender_id, recipient_id, client_msg_id, ciphertext, sender_copy, created_at, delivered_at`,
              [
                connection!.userId,
                input.to,
                input.clientMsgId,
                input.ciphertext,
                input.senderCopy,
              ],
            );
            const isNew = inserted.rows.length > 0;
            let row = inserted.rows[0];
            if (!row) {
              const existing = await pool.query<MessageRow>(
                `SELECT id, sender_id, recipient_id, client_msg_id, ciphertext,
                        sender_copy, created_at, delivered_at, seq::text AS seq
                 FROM messages WHERE sender_id=$1 AND client_msg_id=$2`,
                [connection!.userId, input.clientMsgId],
              );
              row = existing.rows[0];
              if (!row)
                throw new Error("Conflicting message row was not found");
            }
            if (row.recipient_id !== input.to) {
              errorFrame(socket, "client_msg_id_conflict", input.clientMsgId);
              return;
            }

            const createdAt = row.created_at.toISOString();
            hub.sendToUser(connection!.userId, {
              type: "sent",
              clientMsgId: row.client_msg_id,
              id: row.id,
              createdAt,
              seq: row.seq,
            });
            if (isNew) {
              if (row.recipient_id !== connection!.userId) {
                hub.sendToUser(
                  connection!.userId,
                  {
                    type: "own_message",
                    id: row.id,
                    to: row.recipient_id,
                    clientMsgId: row.client_msg_id,
                    senderCopy: row.sender_copy,
                    createdAt,
                    seq: row.seq,
                  },
                  socket,
                );
              }
              const clear = await pool.query<{ clearedBeforeSeq: string }>(
                `SELECT COALESCE(
                   (SELECT cleared_before_seq::text FROM conversation_clears
                    WHERE user_id=$1 AND peer_id=$2),
                   '0'
                 ) AS "clearedBeforeSeq"`,
                [row.recipient_id, row.sender_id],
              );
              if (BigInt(row.seq) > BigInt(clear.rows[0]!.clearedBeforeSeq)) {
                hub.sendToUser(row.recipient_id, {
                  type: "message",
                  id: row.id,
                  from: row.sender_id,
                  ciphertext: row.ciphertext,
                  createdAt,
                  seq: row.seq,
                });
                if (options.push && row.recipient_id !== row.sender_id) {
                  void options.push
                    .notifyNewMessage(row.recipient_id, (deviceId) =>
                      [...(perUser.get(row.recipient_id) ?? [])].some(
                        (connection) =>
                          connection.deviceId === deviceId &&
                          connection.visible,
                      ),
                    )
                    .catch((error: unknown) =>
                      app.log.error(
                        {
                          errorType:
                            error instanceof Error ? error.name : typeof error,
                        },
                        "Push notification failed",
                      ),
                    );
                }
              }
              if (!wasVisible)
                await notifyNewlyVisiblePair(row.sender_id, row.recipient_id);
            }
            return;
          }

          if (type === "ack") {
            const parsed = ackSchema.safeParse(frame);
            if (!parsed.success) {
              errorFrame(socket, "invalid_frame");
              return;
            }
            const ids = parsed.data.ids;
            if (!ids.length) return;
            const acknowledged = await pool.query<MessageRow>(
              `UPDATE messages SET delivered_at=now()
               WHERE recipient_id=$1 AND id=ANY($2::uuid[]) AND delivered_at IS NULL
               RETURNING id, sender_id, recipient_id, client_msg_id, ciphertext, sender_copy, created_at, delivered_at`,
              [connection!.userId, ids],
            );
            for (const row of acknowledged.rows) {
              hub.sendToUser(row.sender_id, {
                type: "delivered",
                id: row.id,
                clientMsgId: row.client_msg_id,
                at: row.delivered_at!.toISOString(),
              });
            }
            await hub.acknowledge(socket, ids, connection!.userId);
            return;
          }

          if (type === "call_signal") {
            const raw = data.toString();
            if (Buffer.byteLength(raw, "utf8") > 16 * 1024) {
              errorFrame(socket, "invalid_frame");
              return;
            }
            const parsed = callSignalSchema.safeParse(frame);
            if (
              !parsed.success ||
              decodeBase64Size(parsed.data?.ciphertext ?? "") <= 0 ||
              decodeBase64Size(parsed.data?.ciphertext ?? "") > 11_325
            ) {
              errorFrame(socket, "invalid_frame");
              return;
            }
            const input = parsed.data;
            if (input.kind === "invite" && input.to !== connection!.userId) {
              const visibility = await getPresenceVisibility([
                { connection: connection!, peerId: input.to },
              ]);
              if (!visibility.get(`${connection!.userId}:${input.to}`)) {
                if (socket.readyState === WebSocket.OPEN)
                  socket.send(
                    JSON.stringify({
                      type: "call_failed",
                      callId: input.callId,
                      code: "not_allowed",
                    }),
                  );
                return;
              }
            }
            if (closed || !connections.has(connection!)) return;
            // For non-invite kinds, to is schema-validated but routing is determined by the registry.
            const calleeOnline = (perUser.get(input.to)?.size ?? 0) > 0;
            const calleePushable =
              input.kind === "invite"
                ? await (options.push?.canRingCall(input.to) ?? false)
                : false;
            if (closed || !connections.has(connection!)) return;
            const forwardContext: CallFrame = {
              kind: input.kind,
              callId: input.callId,
              from: connection!.userId,
              counter: input.counter,
              sentAt: input.sentAt,
              ciphertext: input.ciphertext,
            };
            const result =
              input.kind === "invite"
                ? calls.invite({
                    callId: input.callId,
                    from: connection!.userId,
                    to: input.to,
                    endpoint: connection!.endpoint,
                    counter: input.counter,
                    sentAt: input.sentAt,
                    calleeOnline,
                    calleePushable,
                    resumeKey: connection!.resumeKey,
                    frame: forwardContext,
                  })
                : calls.signal({
                    kind: input.kind,
                    callId: input.callId,
                    from: connection!.userId,
                    endpoint: connection!.endpoint,
                    counter: input.counter,
                    sentAt: input.sentAt,
                    resumeKey: connection!.resumeKey,
                    frame: forwardContext,
                  });
            if (!result.ok) {
              socket.send(
                JSON.stringify({
                  type: "call_failed",
                  callId: input.callId,
                  code: result.code,
                }),
              );
              return;
            }
            deliverCalls(result.deliveries, forwardContext);
            if (input.kind === "invite" && options.push) {
              void Promise.resolve()
                .then(() =>
                  options.push!.startCallRinging({
                    callId: input.callId,
                    userId: input.to,
                    isDeviceVisible: (deviceId) =>
                      [...(perUser.get(input.to) ?? [])].some(
                        (target) =>
                          target.deviceId === deviceId && target.visible,
                      ),
                  }),
                )
                .catch((error: unknown) =>
                  app.log.error(
                    {
                      errorType:
                        error instanceof Error ? error.name : typeof error,
                    },
                    "Call push notification failed",
                  ),
                );
            }
            return;
          }

          if (type === "file_signal") {
            const parsed = fileSignalSchema.safeParse(frame);
            if (
              Buffer.byteLength(data.toString(), "utf8") > 16 * 1024 ||
              !parsed.success ||
              decodeBase64Size(parsed.data?.ciphertext ?? "") <= 0 ||
              decodeBase64Size(parsed.data?.ciphertext ?? "") > 11_325
            ) {
              errorFrame(socket, "invalid_frame");
              return;
            }
            const input = parsed.data;
            if (input.kind === "offer") {
              const visibility = await getPresenceVisibility([
                { connection: connection!, peerId: input.to },
              ]);
              if (!visibility.get(`${connection!.userId}:${input.to}`)) {
                socket.send(
                  JSON.stringify({
                    type: "file_failed",
                    transferId: input.transferId,
                    code: "not_allowed",
                  }),
                );
                return;
              }
            }
            if (closed || !connections.has(connection!)) return;
            const frameOut: FileFrame = {
              kind: input.kind,
              transferId: input.transferId,
              from: connection!.userId,
              counter: input.counter,
              sentAt: input.sentAt,
              ciphertext: input.ciphertext,
            };
            const result =
              input.kind === "offer"
                ? files.offer({
                    transferId: input.transferId,
                    from: connection!.userId,
                    to: input.to,
                    endpoint: connection!.endpoint,
                    recipientEndpoints: [...(perUser.get(input.to) ?? [])].map(
                      (item) => item.endpoint,
                    ),
                    sentAt: input.sentAt,
                    frame: frameOut,
                  })
                : files.signal({
                    transferId: input.transferId,
                    from: connection!.userId,
                    endpoint: connection!.endpoint,
                    frame: frameOut,
                  });
            if (!result.ok)
              socket.send(
                JSON.stringify({
                  type: "file_failed",
                  transferId: input.transferId,
                  code: result.code,
                }),
              );
            else deliverFiles(result.events);
            return;
          }

          if (type === "call_resume") {
            const parsed = callResumeSchema.safeParse(frame);
            if (!parsed.success) {
              errorFrame(socket, "invalid_frame");
              return;
            }
            const result = calls.resume({
              callId: parsed.data.callId,
              userId: connection!.userId,
              endpoint: connection!.endpoint,
              resumeKey: connection!.resumeKey,
            });
            if (!result.ok) {
              if (socket.readyState === WebSocket.OPEN)
                socket.send(
                  JSON.stringify({
                    type: "call_failed",
                    callId: parsed.data.callId,
                    code: result.code,
                  }),
                );
              return;
            }
            deliverCalls(result.deliveries);
            return;
          }

          if (type === "call_leave") {
            const parsed = callLeaveSchema.safeParse(frame);
            if (!parsed.success) {
              errorFrame(socket, "invalid_frame");
              return;
            }
            deliverCalls(
              calls.leave({
                callId: parsed.data.callId,
                userId: connection!.userId,
                endpoint: connection!.endpoint,
              }),
            );
            return;
          }

          errorFrame(socket, "invalid_frame");
        } catch (error) {
          const errorType = error instanceof Error ? error.name : typeof error;
          const errorMessage =
            error instanceof Error ? error.message : "Unknown frame error";
          app.log.error(
            { event: "ws_frame_error", errorType, errorMessage },
            "WebSocket frame processing failed",
          );
          errorFrame(socket, "internal_error", frameClientMsgId);
        }
      }

      socket.on("message", (data, isBinary) => {
        frameQueue = frameQueue
          .then(() => processFrame(data, isBinary))
          .catch((error: unknown) => {
            const errorType =
              error instanceof Error ? error.name : typeof error;
            const errorMessage =
              error instanceof Error ? error.message : "Unknown frame error";
            app.log.error(
              { event: "ws_frame_error", errorType, errorMessage },
              "WebSocket frame processing failed",
            );
            errorFrame(
              socket,
              "internal_error",
              clientMsgIdFromData(data, isBinary),
            );
          });
      });
    },
  );

  const heartbeat = setInterval(() => {
    for (const connection of connections) {
      if (!connection.alive) {
        connection.socket.terminate();
        remove(connection);
        continue;
      }
      connection.alive = false;
      connection.socket.ping();
    }
    const current = Date.now();
    for (const [userId, userSockets] of perUser) {
      if (
        userSockets.size &&
        current - (lastSeenWrites.get(userId) ?? 0) >= 60_000
      ) {
        void persistLastSeen(userId).catch((error: unknown) =>
          app.log.error(
            { errorType: error instanceof Error ? error.name : typeof error },
            "Presence heartbeat update failed",
          ),
        );
      }
    }
  }, 30_000);
  heartbeat.unref();
  app.addHook("onClose", async () => clearInterval(heartbeat));
  const callSweep = setInterval(() => deliverCalls(calls.sweep()), 10_000);
  callSweep.unref();
  app.addHook("onClose", async () => clearInterval(callSweep));
  const fileSweep = setInterval(() => deliverFiles(files.sweep()), 1_000);
  fileSweep.unref();
  app.addHook("onClose", async () => clearInterval(fileSweep));
  (
    app as FastifyInstance & { closeWsToken?: (hash: string) => void }
  ).closeWsToken = closeToken;
  return hub;
}

export function getWebSocketMemoryState(app: FastifyInstance) {
  if (process.env.NODE_ENV !== "test")
    throw new Error("WebSocket memory state is available in tests only");
  return (
    (
      app as FastifyInstance & {
        getWebSocketMemoryState?: () => {
          users: number;
          readWindows: number;
          subscribedConnections: number;
        };
      }
    ).getWebSocketMemoryState?.() ?? {
      users: 0,
      readWindows: 0,
      subscribedConnections: 0,
    }
  );
}

export function closeWebSocketsForToken(app: FastifyInstance, hash: string) {
  (
    app as FastifyInstance & { closeWsToken?: (hash: string) => void }
  ).closeWsToken?.(hash);
}
