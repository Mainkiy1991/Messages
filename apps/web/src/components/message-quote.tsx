import type { ChatMessage } from "../lib/chat-controller.js";
import { resolveQuote } from "../lib/reply.js";

export function MessageQuote({
  replyRef,
  replyDirection,
  messages,
  myLabel,
  peerLabel,
  isSavedChat,
  missingLabel,
  deletedLabel,
  onJump,
}: {
  replyRef: NonNullable<ChatMessage["replyTo"]>;
  replyDirection: "in" | "out";
  messages: readonly Pick<
    ChatMessage,
    "replayId" | "direction" | "deleted" | "text"
  >[];
  myLabel: string;
  peerLabel: string;
  isSavedChat: boolean;
  missingLabel: string;
  deletedLabel: string;
  onJump: (replayId: string) => void;
}) {
  const quote = resolveQuote({
    ref: replyRef,
    replyDirection,
    messages,
    myLabel,
    peerLabel,
    isSavedChat,
  });
  const authorIsMe =
    isSavedChat ||
    (replyDirection === "out"
      ? replyRef.author === "self"
      : replyRef.author === "other");
  const source = messages.find(
    (message) =>
      message.replayId === replyRef.id &&
      message.direction === (authorIsMe ? "out" : "in"),
  );
  const text =
    quote.kind === "deleted"
      ? deletedLabel
      : quote.kind === "missing"
        ? missingLabel
        : quote.text;

  return (
    <button
      type="button"
      className="message-quote"
      data-testid="message-quote"
      aria-label={`${quote.authorLabel}: ${text}`}
      onClick={() => {
        if (quote.kind !== "missing" && source) onJump(replyRef.id);
      }}
    >
      <span className="message-quote-author">{quote.authorLabel}</span>
      <span className="message-quote-text">{text}</span>
    </button>
  );
}
