export function messageRowTargetsEmptyArea(
  target: EventTarget | null,
  currentTarget: EventTarget | null,
): boolean {
  return target !== null && target === currentTarget;
}

export type MessageRowPointerDownPlan = {
  trackPointer: boolean;
  consumeSuppressedClick: boolean;
  startLongPress: boolean;
};

export function messageRowPointerDownPlan(input: {
  emptyArea: boolean;
  selectable: boolean;
  selectionMode: boolean;
}): MessageRowPointerDownPlan {
  if (!input.emptyArea || !input.selectable) {
    return {
      trackPointer: false,
      consumeSuppressedClick: false,
      startLongPress: false,
    };
  }
  if (input.selectionMode) {
    return {
      trackPointer: true,
      consumeSuppressedClick: true,
      startLongPress: false,
    };
  }
  return {
    trackPointer: true,
    consumeSuppressedClick: false,
    startLongPress: true,
  };
}

export type MessageRowClickAction = "ignore" | "suppress" | "toggle" | "menu";

export function messageRowClickAction(input: {
  selectionMode: boolean;
  pointerType: string | undefined;
  suppressedClick: boolean;
}): MessageRowClickAction {
  if (input.suppressedClick) return "suppress";
  if (input.selectionMode) return "toggle";
  if (input.pointerType === "touch" || input.pointerType === "pen")
    return "menu";
  return "ignore";
}

export function messageRowBlocksContextMenu(input: {
  selectionMode: boolean;
  pointerType: string | undefined;
}): boolean {
  return (
    !input.selectionMode &&
    (input.pointerType === "touch" || input.pointerType === "pen")
  );
}
