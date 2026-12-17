import type { ChatMessage } from "./chat-controller.js";
import { FORWARD_MAX_MESSAGES } from "./forward.js";
import { canDeleteMessage } from "./message-delete.js";
import { canEditMessage } from "./message-edit.js";
import { canForward, canReplyTo } from "./reply.js";

export type SelectionMessage = {
  id: string;
  text: string;
  deleted?: boolean;
  decryptFailed?: boolean;
};

export type SelectionActionMessage = SelectionMessage &
  Pick<
    ChatMessage,
    "direction" | "status" | "replayId" | "clientMsgId" | "replayAuthor" | "seq"
  >;

export type SelectionActions = {
  reply: boolean;
  edit: boolean;
  delete: boolean;
  copy: boolean;
  forward: boolean;
};

export function isSelectable(message: SelectionMessage): boolean {
  return (
    !message.deleted && !message.decryptFailed && message.text.trim().length > 0
  );
}

export function toggleSelected(ids: readonly string[], id: string): string[] {
  return ids.includes(id)
    ? ids.filter((current) => current !== id)
    : [...ids, id];
}

export function pruneSelection(
  ids: readonly string[],
  messages: readonly SelectionMessage[],
): string[] {
  const selectableIds = new Set(
    messages.filter(isSelectable).map((message) => message.id),
  );
  return ids.filter((id) => selectableIds.has(id));
}

export function joinSelectedTexts(
  messages: readonly SelectionMessage[],
  ids: readonly string[],
): string {
  const selected = new Set(ids);
  return messages
    .filter((message) => selected.has(message.id) && isSelectable(message))
    .map((message) => message.text)
    .join("\n");
}

export function selectionActions(
  messages: readonly SelectionActionMessage[],
  ids: readonly string[],
  ctx: { userId?: string; editState: boolean },
): SelectionActions {
  const selectedIds = new Set(ids);
  const selected = messages.filter((message) => selectedIds.has(message.id));
  const single = selected.length === 1 ? selected[0]! : null;
  return {
    reply: single !== null && canReplyTo(single),
    edit:
      single !== null && !ctx.editState && canEditMessage(single, ctx.userId),
    delete: single !== null && !ctx.editState && canDeleteMessage(single),
    copy: true,
    forward:
      selected.length > 0 &&
      selected.length <= FORWARD_MAX_MESSAGES &&
      selected.every((message) => canForward(message)),
  };
}
