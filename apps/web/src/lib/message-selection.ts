export type SelectionMessage = {
  id: string;
  text: string;
  deleted?: boolean;
  decryptFailed?: boolean;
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
