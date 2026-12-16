export const SELECTION_TEXT_READY_FALLBACK_MS = 1500;

export type SelectionTextEntry = "long-press" | "menu";

/**
 * Text becomes selectable in selection mode only after the finger is lifted,
 * so a long press cannot select the word under the finger. The menu item is
 * tapped after the finger is already up, so text is ready at once.
 */
export function selectionTextReadyOnEnter(entry: SelectionTextEntry): boolean {
  return entry === "menu";
}

/** While locked, any text selection inside selection mode is cleared. */
export function selectionTextLocked(
  selectionMode: boolean,
  selectionTextReady: boolean,
): boolean {
  return selectionMode && !selectionTextReady;
}
