import type { ChatMessage } from "./chat-controller.js";

export function makeReplyPreview(text: string): string {
  return Array.from(text.replace(/\s+/gu, " ").trim()).slice(0, 120).join("");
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
