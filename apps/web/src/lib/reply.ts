import { sanitizeReplyPreview } from "@messages/crypto";
import type { ChatMessage } from "./chat-controller.js";

export function makeReplyPreview(text: string): string {
  return Array.from(sanitizeReplyPreview(text)).slice(0, 120).join("");
}

export function canReplyTo(
  message: Pick<
    ChatMessage,
    | "id"
    | "clientMsgId"
    | "replayId"
    | "text"
    | "deleted"
    | "decryptFailed"
    | "call"
  >,
): boolean {
  return (
    Boolean(message.id) &&
    message.id !== message.clientMsgId &&
    Boolean(message.replayId) &&
    !message.deleted &&
    !message.decryptFailed &&
    !message.call &&
    Boolean(makeReplyPreview(message.text))
  );
}

export function canForward(
  message: Pick<ChatMessage, "text" | "deleted" | "decryptFailed" | "call">,
): boolean {
  return (
    typeof message.text === "string" &&
    message.text.trim().length > 0 &&
    !message.deleted &&
    !message.decryptFailed &&
    !message.call
  );
}

export type ResolvedQuote =
  | { kind: "text"; authorLabel: string; text: string }
  | { kind: "deleted"; authorLabel: string }
  | { kind: "missing"; authorLabel: string };

export function resolveQuote(input: {
  ref: { id: string; author: "self" | "other"; preview: string };
  replyDirection: "in" | "out";
  messages: readonly Pick<
    ChatMessage,
    "replayId" | "direction" | "deleted" | "text"
  >[];
  myLabel: string;
  peerLabel: string;
  isSavedChat?: boolean;
}): ResolvedQuote {
  const authorIsMe =
    input.isSavedChat ||
    (input.replyDirection === "out"
      ? input.ref.author === "self"
      : input.ref.author === "other");
  const authorLabel = authorIsMe ? input.myLabel : input.peerLabel;
  const direction = authorIsMe ? "out" : "in";
  const original = input.messages.find(
    (message) =>
      message.replayId === input.ref.id && message.direction === direction,
  );

  if (original?.deleted) return { kind: "deleted", authorLabel };
  if (original)
    return {
      kind: "text",
      authorLabel,
      text: makeReplyPreview(original.text),
    };
  if (authorIsMe) return { kind: "missing", authorLabel };
  return {
    kind: "text",
    authorLabel,
    text: makeReplyPreview(input.ref.preview),
  };
}
