export const CALL_IP_NOTICE_KEY = "messages-call-ip-notice-v1";

export function hasSeenCallIpNotice(
  storage: Pick<Storage, "getItem"> = globalThis.localStorage,
): boolean {
  try {
    return storage.getItem(CALL_IP_NOTICE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markCallIpNoticeSeen(
  storage: Pick<Storage, "setItem"> = globalThis.localStorage,
): void {
  try {
    storage.setItem(CALL_IP_NOTICE_KEY, "1");
  } catch {
    // Storage may be unavailable; show the notice again next time.
  }
}
