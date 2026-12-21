export type NewChatHistory = Pick<History, "state" | "replaceState">;

export type NewChatWindowHandle = {
  isOpen: () => boolean;
  entryReplacedByChat: () => void;
  close: () => void;
};

/* An opened chat takes over the window entry, so closing never goes Back. */
export function closeNewChatIntoChat({
  history,
  href,
  peerId,
  newChatWindow,
}: {
  history: NewChatHistory;
  href: string;
  peerId: string;
  newChatWindow: NewChatWindowHandle;
}): void {
  const state = history.state as Record<string, unknown> | null;
  if (newChatWindow.isOpen() && state?.newChat) {
    history.replaceState({ chat: peerId }, "", href);
    newChatWindow.entryReplacedByChat();
  }
  newChatWindow.close();
}
