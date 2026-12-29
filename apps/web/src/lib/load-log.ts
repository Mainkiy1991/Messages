import { ApiError } from "./api.js";
import type { SocketState } from "./websocket.js";

export type LoadFailureWhat = "session" | "conversations" | "contacts";
export type LoadFailureKind = "timeout" | "network" | "http" | "other";
export type LoadFailure = {
  at: number;
  what: LoadFailureWhat;
  kind: LoadFailureKind;
  status?: number;
  durationMs: number;
  online: boolean;
  visible: boolean;
  ws: SocketState;
};

const KEY = "messages.loadFailures";
const LIMIT = 20;

function valid(value: unknown): value is LoadFailure {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<LoadFailure>;
  return (
    typeof item.at === "number" &&
    (item.what === "session" ||
      item.what === "conversations" ||
      item.what === "contacts") &&
    (item.kind === "timeout" ||
      item.kind === "network" ||
      item.kind === "http" ||
      item.kind === "other") &&
    (item.kind === "http"
      ? typeof item.status === "number"
      : item.status === undefined) &&
    typeof item.durationMs === "number" &&
    typeof item.online === "boolean" &&
    typeof item.visible === "boolean" &&
    (item.ws === "connected" ||
      item.ws === "connecting" ||
      item.ws === "offline")
  );
}

export function getLoadFailures(): LoadFailure[] {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every(valid)) return [];
    return parsed.slice(-LIMIT);
  } catch {
    return [];
  }
}

export function recordLoadFailure(
  failure: Omit<LoadFailure, "at" | "kind" | "status"> & {
    at?: number;
    error: unknown;
  },
): void {
  try {
    let kind: LoadFailureKind = "other";
    let status: number | undefined;
    const error = failure.error;
    if (
      (error instanceof ApiError &&
        error.status === 0 &&
        error.code === "network_timeout") ||
      (error instanceof DOMException &&
        (error.name === "AbortError" || error.name === "TimeoutError"))
    ) {
      kind = "timeout";
    } else if (error instanceof TypeError) {
      kind = "network";
    } else if (error instanceof ApiError) {
      kind = "http";
      status = error.status;
    }
    const next: LoadFailure = {
      what: failure.what,
      durationMs: failure.durationMs,
      online: failure.online,
      visible: failure.visible,
      ws: failure.ws,
      at: failure.at ?? Date.now(),
      kind,
      ...(status === undefined ? {} : { status }),
    };
    const entries = getLoadFailures();
    entries.push(next);
    globalThis.localStorage?.setItem(
      KEY,
      JSON.stringify(entries.slice(-LIMIT)),
    );
  } catch {
    // Diagnostics must never interfere with loading.
  }
}
