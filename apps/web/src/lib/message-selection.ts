import type { CallRecord } from "@messages/crypto";
import type { ChatMessage } from "./chat-controller.js";
import { isCallRecord } from "./call-view.js";
import { FORWARD_MAX_MESSAGES } from "./forward.js";
import { canDeleteMessage } from "./message-delete.js";
import { canEditMessage } from "./message-edit.js";
import { canForward, canReplyTo } from "./reply.js";

export type SelectionMessage = {
  id: string;
  text: string;
  deleted?: boolean;
  decryptFailed?: boolean;
  call?: CallRecord;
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
  deleteMany: boolean;
  deleteOverLimit: boolean;
  hide: boolean;
  copy: boolean;
  forward: boolean;
};

/** Most incoming messages one hide request may carry. */
export const HIDE_MAX_MESSAGES = 100;

/** Most own messages one delete-many run may send (server: 60 per minute). */
export const DELETE_MANY_MAX_MESSAGES = 30;

type HideContext = { userId?: string; peerId?: string };

function isHideable(message: SelectionActionMessage): boolean {
  return message.direction === "in" && !message.deleted && Boolean(message.seq);
}

function isSavedChat(ctx: HideContext): boolean {
  return (
    ctx.peerId !== undefined &&
    ctx.userId !== undefined &&
    ctx.peerId === ctx.userId
  );
}

/**
 * True when the selection holds only incoming rows of a peer chat, with no
 * upper bound on the count. The action itself is offered up to the request
 * limit; beyond it the button stays visible but disabled.
 */
export function canHideSelection(
  messages: readonly SelectionActionMessage[],
  ids: readonly string[],
  ctx: HideContext,
): boolean {
  if (isSavedChat(ctx)) return false;
  const selectedIds = new Set(ids);
  const selected = messages.filter((message) => selectedIds.has(message.id));
  return selected.length > 0 && selected.every(isHideable);
}

export function isSelectable(message: SelectionMessage): boolean {
  if (message.deleted || message.decryptFailed) return false;
  if (isCallRecord(message)) return true;
  return message.text.trim().length > 0;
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
    .filter(
      (message) =>
        selected.has(message.id) &&
        isSelectable(message) &&
        !isCallRecord(message),
    )
    .map((message) => message.text)
    .join("\n");
}

export function selectionActions(
  messages: readonly SelectionActionMessage[],
  ids: readonly string[],
  ctx: { userId?: string; editState: boolean; peerId?: string },
): SelectionActions {
  const selectedIds = new Set(ids);
  const selected = messages.filter((message) => selectedIds.has(message.id));
  const single = selected.length === 1 ? selected[0]! : null;
  /* Copy and forward skip call records; only-record selections get neither. */
  const plainSelected = selected.filter((message) => !isCallRecord(message));
  const ownDeletable =
    selected.length > 0 &&
    selected.every((message) => canDeleteMessage(message));
  const deleteSingle =
    single !== null && !ctx.editState && canDeleteMessage(single);
  const deleteMany =
    !ctx.editState &&
    !deleteSingle &&
    selected.length >= 2 &&
    selected.length <= DELETE_MANY_MAX_MESSAGES &&
    ownDeletable;
  const deleteOverLimit =
    !ctx.editState &&
    selected.length > DELETE_MANY_MAX_MESSAGES &&
    ownDeletable;
  return {
    reply: single !== null && canReplyTo(single),
    edit:
      single !== null && !ctx.editState && canEditMessage(single, ctx.userId),
    delete: deleteSingle,
    deleteMany,
    deleteOverLimit,
    hide:
      selected.length <= HIDE_MAX_MESSAGES &&
      canHideSelection(messages, ids, ctx),
    copy: plainSelected.length > 0,
    forward:
      plainSelected.length > 0 &&
      plainSelected.length <= FORWARD_MAX_MESSAGES &&
      plainSelected.every((message) => canForward(message)),
  };
}
