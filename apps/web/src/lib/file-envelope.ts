export const FILE_MAX_BYTES = 100 * 1024 * 1024;

export type FileEnvelope =
  | { v: 1; type: "offer"; name: string; size: number }
  | { v: 1; type: "accept" | "reject" | "cancel" }
  | { v: 1; type: "done" }
  | { v: 1; type: "signal"; step: "description"; sdp: string }
  | {
      v: 1;
      type: "signal";
      step: "candidate";
      candidate: string;
      sdpMid: string | null;
      sdpMLineIndex: number | null;
    }
  | { v: 1; type: "signal"; step: "failed" };

const bidiAndControl = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
const invalidPathCharacters = /[/\\:*?"<>|]/gu;

export function sanitizeFileName(input: string): string {
  let name = input
    .replace(bidiAndControl, "")
    .replace(invalidPathCharacters, "_")
    .replace(/^[. ]+|[. ]+$/gu, "");
  const characters = Array.from(name);
  if (characters.length > 200) {
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 ? name.slice(dot) : "";
    const extensionLength = Array.from(extension).length;
    if (extensionLength > 20) {
      name = characters.slice(0, 200).join("");
    } else {
      const stem = dot > 0 ? name.slice(0, dot) : name;
      name =
        Array.from(stem)
          .slice(0, 200 - extensionLength)
          .join("") + extension;
    }
  }
  name = name.replace(/^[. ]+|[. ]+$/gu, "");
  return name || "file";
}

export function encodeFileEnvelope(value: FileEnvelope): Uint8Array {
  const clean =
    value.type === "offer"
      ? { ...value, name: sanitizeFileName(value.name) }
      : value;
  return new TextEncoder().encode(JSON.stringify(clean));
}

export function decodeFileEnvelope(
  bytes: Uint8Array,
  kind: string,
): FileEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new TypeError("Invalid file envelope");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid file envelope");
  const item = value as Record<string, unknown>;
  if (item.v !== 1 || item.type !== kind)
    throw new TypeError("Invalid file envelope");
  if (item.type === "offer") {
    if (
      Object.keys(item).sort().join(",") !== "name,size,type,v" ||
      typeof item.name !== "string" ||
      !Number.isSafeInteger(item.size) ||
      (item.size as number) < 1 ||
      (item.size as number) > FILE_MAX_BYTES
    )
      throw new TypeError("Invalid file offer");
    return {
      v: 1,
      type: "offer",
      name: sanitizeFileName(item.name),
      size: item.size as number,
    };
  }
  if (
    ["accept", "reject", "cancel"].includes(String(item.type)) &&
    Object.keys(item).sort().join(",") === "type,v"
  )
    return { v: 1, type: item.type as "accept" | "reject" | "cancel" };
  if (item.type === "done" && Object.keys(item).sort().join(",") === "type,v")
    return { v: 1, type: "done" };
  if (item.type === "signal") {
    if (
      item.step === "description" &&
      Object.keys(item).sort().join(",") === "sdp,step,type,v" &&
      typeof item.sdp === "string" &&
      item.sdp.length > 0 &&
      item.sdp.length <= 8000
    )
      return { v: 1, type: "signal", step: "description", sdp: item.sdp };
    if (
      item.step === "candidate" &&
      Object.keys(item).sort().join(",") ===
        "candidate,sdpMLineIndex,sdpMid,step,type,v" &&
      typeof item.candidate === "string" &&
      item.candidate.length >= 1 &&
      item.candidate.length <= 1000 &&
      (typeof item.sdpMid === "string" || item.sdpMid === null) &&
      (item.sdpMLineIndex === null ||
        (Number.isInteger(item.sdpMLineIndex) &&
          (item.sdpMLineIndex as number) >= 0))
    )
      return {
        v: 1,
        type: "signal",
        step: "candidate",
        candidate: item.candidate,
        sdpMid: item.sdpMid,
        sdpMLineIndex: item.sdpMLineIndex as number | null,
      };
    if (
      item.step === "failed" &&
      Object.keys(item).sort().join(",") === "step,type,v"
    )
      return { v: 1, type: "signal", step: "failed" };
  }
  throw new TypeError("Invalid file envelope");
}
