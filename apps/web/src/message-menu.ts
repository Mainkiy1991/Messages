export type MessageMenuItem =
  "reply" | "forward" | "copy" | "edit" | "delete" | "select";

export function shouldSuppressMenuOpen(now: number, suppressUntil: number) {
  return now < suppressUntil;
}

export function getMessageMenuItems(input: {
  direction: "in" | "out";
  deleted: boolean;
  hasText: boolean;
  decryptFailed: boolean;
  canReply: boolean;
  canForward: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canSelect: boolean;
  cleared: boolean;
  isCall?: boolean;
}): MessageMenuItem[] {
  if (input.deleted || input.cleared) return [];
  const items: MessageMenuItem[] = [];
  if (input.isCall) {
    if (input.direction === "out" && input.canDelete) items.push("delete");
    if (input.canSelect) items.push("select");
    return items;
  }
  if (!input.decryptFailed && input.canReply) items.push("reply");
  if (!input.decryptFailed && input.canForward) items.push("forward");
  if (!input.decryptFailed && input.hasText) items.push("copy");
  if (input.direction === "out" && input.canEdit) items.push("edit");
  if (input.direction === "out" && input.canDelete) items.push("delete");
  if (input.canSelect && !input.decryptFailed && input.hasText)
    items.push("select");
  return items;
}

export type MessageMenuPosition = {
  left: number;
  top: number;
  width: number;
};

export function computeMenuPosition(input: {
  bubbleRect: { top: number; bottom: number; left: number; right: number };
  viewportWidth: number;
  viewportHeight: number;
  menuWidth: number;
  menuHeight: number;
}): MessageMenuPosition {
  const width = Math.min(input.menuWidth, input.viewportWidth - 32);
  let left = (input.viewportWidth - width) / 2;
  left = Math.max(8, Math.min(left, input.viewportWidth - width - 8));

  const below = input.bubbleRect.bottom + 8;
  const above = input.bubbleRect.top - input.menuHeight - 8;
  let top: number;
  if (below + input.menuHeight <= input.viewportHeight - 8) {
    top = below;
  } else if (above >= 8) {
    top = above;
  } else {
    top = Math.max(
      8,
      Math.min(
        input.viewportHeight - input.menuHeight - 8,
        input.viewportHeight - input.menuHeight,
      ),
    );
  }
  return { left, top, width };
}
