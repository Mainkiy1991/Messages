import type { ChatMessage } from "../lib/chat-controller.js";

/**
 * Small caption above the text of a forwarded bubble. It is plain text, not a
 * control: the click belongs to the bubble and opens the usual message menu.
 */
export function ForwardedMark({
  message,
  label,
}: {
  message: Pick<ChatMessage, "forwarded" | "deleted" | "replyTo">;
  label: string;
}) {
  if (
    message.forwarded !== true ||
    message.deleted ||
    message.replyTo !== undefined
  )
    return null;
  return (
    <span className="message-forwarded" data-testid="message-forwarded">
      {label}
    </span>
  );
}
