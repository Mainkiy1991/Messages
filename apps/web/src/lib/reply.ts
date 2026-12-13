import { sanitizeReplyPreview } from "@messages/crypto";
import type { ChatMessage } from "./chat-controller.js";

export function makeReplyPreview(text: string): string {
  return Array.from(sanitizeReplyPreview(text)).slice(0, 120).join("");
}

export function canReplyTo(
  message: Pick<
    ChatMessage,
    "id" | "clientMsgId" | "text" | "deleted" | "decryptFailed"
  >,
): boolean {
  return (
    Boolean(message.id) &&
    message.id !== message.clientMsgId &&
    !message.deleted &&
    !message.decryptFailed &&
    Boolean(message.text.trim())
  );
}
