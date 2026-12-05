import { useEffect, useMemo, useRef, useState } from "react";
import type { Language, Strings } from "../i18n.js";
import type { ChatController } from "../lib/chat-controller.js";
import { createBrowserPushClient } from "../lib/push-browser.js";
import {
  disableNotifications,
  enableNotifications,
  runBusy,
} from "../lib/notifications-actions.js";
import {
  notificationsKind,
  type NotificationsKind,
  type NotificationsMessage,
} from "../lib/notifications-view.js";
import type { PushStatus } from "../lib/push.js";

export type NotificationsScreenProps = {
  kind: NotificationsKind;
  message: NotificationsMessage | null;
  busy: boolean;
  strings: Strings;
  onEnable(): void;
  onDisable(): void;
};

export function NotificationsScreen(props: NotificationsScreenProps) {
  const { kind, message, busy, strings, onEnable, onDisable } = props;
  const stateText = {
    loading: strings.notificationsLoading,
    needs_home_screen: strings.notificationsHomeScreen,
    unsupported: strings.notificationsUnsupported,
    denied: strings.notificationsDenied,
    server_off: strings.notificationsServerOff,
    on: strings.notificationsStateOn,
    off: strings.notificationsStateOff,
  }[kind];
  const messageText = message
    ? {
        denied: strings.notificationsDenied,
        dismissed: strings.notificationsDismissed,
        failed: strings.notificationsFailed,
        unavailable: strings.notificationsUnavailable,
      }[message]
    : null;
  return (
    <div className="notifications-panel" data-testid="notifications-screen">
      <h3>{strings.notificationsBrowserTitle}</h3>
      <p>{strings.notificationsIntro}</p>
      <p data-testid="notifications-state">{stateText}</p>
      {kind === "off" && (
        <button
          className="secondary profile-item"
          type="button"
          data-testid="notifications-enable"
          disabled={busy}
          onClick={onEnable}
        >
          {strings.notificationsEnable}
        </button>
      )}
      {kind === "on" && (
        <button
          className="secondary profile-item"
          type="button"
          data-testid="notifications-disable"
          disabled={busy}
          onClick={onDisable}
        >
          {strings.notificationsDisable}
        </button>
      )}
      {message && messageText && (
        <p role="alert" data-testid="notifications-message">
          {messageText}
        </p>
      )}
      <p>{strings.notificationsNote}</p>
    </div>
  );
}

export function NotificationsView(props: {
  controller: ChatController;
  strings: Strings;
  language: Language;
}) {
  const { controller, strings, language } = props;
  const client = useMemo(
    () => createBrowserPushClient((fn) => controller.runAuthorized(fn)),
    [controller],
  );
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [message, setMessage] = useState<NotificationsMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    void client.status().then((value) => {
      if (mounted.current) setStatus(value);
    });
    return () => {
      mounted.current = false;
    };
  }, [client]);
  return (
    <NotificationsScreen
      kind={notificationsKind(status)}
      message={message}
      busy={busy}
      strings={strings}
      onEnable={() =>
        void runBusy(
          setBusy,
          () => mounted.current,
          async () => {
            const result = await enableNotifications(client, language);
            if (!mounted.current) return;
            setMessage(result.message);
            setStatus(result.status);
          },
        )
      }
      onDisable={() =>
        void runBusy(
          setBusy,
          () => mounted.current,
          async () => {
            const result = await disableNotifications(client);
            if (!mounted.current) return;
            setMessage(result.message);
            setStatus(result.status);
          },
        )
      }
    />
  );
}
