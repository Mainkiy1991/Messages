export function shouldSubmitOnEnter({
  key,
  shiftKey,
  isComposing,
  touchPrimary,
}: {
  key: string;
  shiftKey: boolean;
  isComposing: boolean;
  touchPrimary: boolean;
}): boolean {
  if (touchPrimary || isComposing) return false;
  return key === "Enter" && !shiftKey;
}
