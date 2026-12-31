import { FILE_MAX_BYTES } from "./file-envelope.js";

export const FILE_CONNECTION_WAIT_MS = 20_000;

export type FileSelectionError = "empty" | "too_large" | "call_busy" | "busy";

export function fileSelectionError(input: {
  size: number;
  callActive: boolean;
  transferBusy: boolean;
}): FileSelectionError | null {
  if (input.size < 1) return "empty";
  if (input.size > FILE_MAX_BYTES) return "too_large";
  if (input.callActive) return "call_busy";
  if (input.transferBusy) return "busy";
  return null;
}

export function canAttachFile(input: {
  screen: string;
  activePeer: string;
  selfId: string;
  editing: boolean;
}): boolean {
  return (
    input.screen === "home" &&
    Boolean(input.activePeer) &&
    input.activePeer !== input.selfId &&
    !input.editing
  );
}

export function canShowFilePanel(
  screen: string,
  controllerAvailable: boolean,
): boolean {
  return screen !== "locked" && controllerAvailable;
}
