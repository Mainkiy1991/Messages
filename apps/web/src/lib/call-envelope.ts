import { CALL_SIGNAL_MAX_PLAINTEXT_BYTES } from "@messages/crypto";

export type CallEnvelope =
  | { v: 1; type: "offer" | "answer"; sdp: string }
  | {
      v: 1;
      type: "candidate";
      candidate: {
        candidate: string;
        sdpMid: string | null;
        sdpMLineIndex: number | null;
        usernameFragment: string | null;
      };
    };
export const CALL_SIGNAL_EXPECTED = {
  invite: "offer",
  accept: "answer",
  ice: "candidate",
} as const;
const encoder = new TextEncoder();
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length &&
  keys.every((key) => key in value);
export function encodeCallEnvelope(env: CallEnvelope): Uint8Array | null {
  try {
    const bytes = encoder.encode(JSON.stringify(env));
    return bytes.length <= CALL_SIGNAL_MAX_PLAINTEXT_BYTES ? bytes : null;
  } catch {
    return null;
  }
}
export function decodeCallEnvelope(
  bytes: Uint8Array,
  expected: "offer" | "answer" | "candidate",
): CallEnvelope | null {
  try {
    const value: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    if (!isObject(value) || value.v !== 1 || value.type !== expected)
      return null;
    if (expected === "offer" || expected === "answer") {
      if (!exactKeys(value, ["v", "type", "sdp"])) return null;
      const sdp = value.sdp;
      if (
        typeof sdp !== "string" ||
        sdp.length < 1 ||
        sdp.length > 10_000 ||
        !sdp.startsWith("v=0") ||
        !sdp.includes("m=audio")
      )
        return null;
      return { v: 1, type: expected, sdp };
    }
    if (
      !exactKeys(value, ["v", "type", "candidate"]) ||
      !isObject(value.candidate)
    )
      return null;
    const candidate = value.candidate;
    if (
      !exactKeys(candidate, [
        "candidate",
        "sdpMid",
        "sdpMLineIndex",
        "usernameFragment",
      ])
    )
      return null;
    if (
      typeof candidate.candidate !== "string" ||
      candidate.candidate.length < 1 ||
      candidate.candidate.length > 512 ||
      !candidate.candidate.startsWith("candidate:")
    )
      return null;
    if (!(
      candidate.sdpMid === null ||
      (typeof candidate.sdpMid === "string" && candidate.sdpMid.length <= 64)
    ))
      return null;
    if (!(
      candidate.sdpMLineIndex === null ||
      (Number.isInteger(candidate.sdpMLineIndex) &&
        (candidate.sdpMLineIndex as number) >= 0 &&
        (candidate.sdpMLineIndex as number) <= 255)
    ))
      return null;
    if (!(
      candidate.usernameFragment === null ||
      (typeof candidate.usernameFragment === "string" &&
        candidate.usernameFragment.length <= 256)
    ))
      return null;
    return {
      v: 1,
      type: "candidate",
      candidate: {
        candidate: candidate.candidate,
        sdpMid: candidate.sdpMid as string | null,
        sdpMLineIndex: candidate.sdpMLineIndex as number | null,
        usernameFragment: candidate.usernameFragment as string | null,
      },
    };
  } catch {
    return null;
  }
}
