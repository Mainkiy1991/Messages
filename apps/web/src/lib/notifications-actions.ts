import type { Language } from "../i18n.js";
import {
  enableResultMessage,
  type NotificationsMessage,
} from "./notifications-view.js";
import type { PushClient, PushStatus } from "./push.js";

export type NotificationsActionResult = {
  message: NotificationsMessage | null;
  status: PushStatus;
};

export async function enableNotifications(
  client: Pick<PushClient, "enable" | "status">,
  language: Language,
): Promise<NotificationsActionResult> {
  const result = await client.enable(language);
  const status = await client.status();
  return { message: enableResultMessage(result), status };
}

export async function disableNotifications(
  client: Pick<PushClient, "disable" | "status">,
): Promise<NotificationsActionResult> {
  await client.disable();
  const status = await client.status();
  return { message: null, status };
}

export async function runBusy(
  setBusy: (busy: boolean) => void,
  isMounted: () => boolean,
  action: () => Promise<void>,
): Promise<void> {
  setBusy(true);
  try {
    await action();
  } catch {
    // A failed action must not break the notifications screen.
  } finally {
    if (isMounted()) setBusy(false);
  }
}
