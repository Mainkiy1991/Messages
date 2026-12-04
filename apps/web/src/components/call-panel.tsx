import type { Strings } from "../i18n.js";
import { callAvatarInitial, showsIpHint } from "../lib/call-view.js";

export type CallPanelView =
  "incoming" | "outgoing" | "connecting" | "active" | "ended" | "notice";
export type CallPanelMode = "window" | "strip";

export type CallPanelProps = {
  view: CallPanelView;
  mode: CallPanelMode;
  t: Strings;
  label: string;
  text: string;
  durationText: string;
  muted: boolean;
  onAccept(): void;
  onDecline(): void;
  onCancel(): void;
  onHangUp(): void;
  onToggleMute(): void;
  onClose(): void;
  onMinimize(): void;
  onExpand(): void;
};

function PhoneIcon({ ended = false }: { ended?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.2 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.96.35 1.9.7 2.8a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.35 1.84.58 2.8.7A2 2 0 0 1 22 16.92z"
        transform={ended ? "rotate(135 12 12)" : undefined}
      />
    </svg>
  );
}

function MicIcon({ muted = false }: { muted?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z M19 10v1a7 7 0 0 1-14 0v-1 M12 18v4 M8 22h8" />
      {muted && <path d="M3 3l18 18" />}
    </svg>
  );
}

function MinimizeIcon() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 14h6v6 M20 10h-6V4 M14 10l7-7 M3 21l7-7" />
    </svg>
  );
}

export function CallPanel(props: CallPanelProps) {
  const { view, mode, t, label, text, durationText, muted } = props;
  const active = view === "active";
  const action =
    view === "incoming"
      ? {
          id: "call-decline",
          title: t.callDecline,
          click: props.onDecline,
          end: true,
          icon: <PhoneIcon ended />,
        }
      : view === "outgoing"
        ? {
            id: "call-cancel",
            title: t.callCancel,
            click: props.onCancel,
            end: true,
            icon: <PhoneIcon ended />,
          }
        : {
            id: "call-hangup",
            title: t.callHangUp,
            click: props.onHangUp,
            end: true,
            icon: <PhoneIcon ended />,
          };

  const muteButton = (withLabel: boolean) => (
    <button
      type="button"
      className={`call-round call-round-mute${muted ? " is-muted" : ""}`}
      data-testid="call-mute"
      aria-label={muted ? t.callUnmute : t.callMute}
      aria-pressed={muted}
      onClick={props.onToggleMute}
    >
      <span className="call-round-icon">
        <MicIcon muted={muted} />
      </span>
      {withLabel && (
        <span className="call-round-label">
          {muted ? t.callUnmute : t.callMute}
        </span>
      )}
    </button>
  );
  const endButton = (withLabel: boolean) => (
    <button
      type="button"
      className="call-round call-round-end"
      data-testid={action.id}
      aria-label={action.title}
      onClick={action.click}
    >
      <span className="call-round-icon">{action.icon}</span>
      {withLabel && <span className="call-round-label">{action.title}</span>}
    </button>
  );

  if (mode === "strip") {
    const status =
      view === "active"
        ? t.callActive(label)
        : view === "connecting"
          ? t.callConnecting(label)
          : t.callOutgoing(label);
    return (
      <section
        className="call-panel call-strip"
        data-testid="call-panel"
        data-mode="strip"
        role="status"
        aria-live="polite"
      >
        <button
          type="button"
          className="call-expand"
          data-testid="call-expand"
          aria-label={t.callExpand}
          onClick={props.onExpand}
        >
          <span>{status}</span>
          {active && (
            <span className="call-strip-timer" data-testid="call-timer">
              {durationText}
            </span>
          )}
        </button>
        {view !== "outgoing" && muteButton(false)}
        {endButton(false)}
      </section>
    );
  }

  const status =
    view === "incoming"
      ? t.callStatusIncoming
      : view === "outgoing"
        ? t.callStatusOutgoing
        : view === "connecting"
          ? t.callStatusConnecting
          : "";
  return (
    <section
      className="call-panel call-window"
      data-testid="call-panel"
      data-mode="window"
      role={view === "incoming" ? "alertdialog" : "dialog"}
      aria-label={view === "incoming" ? t.callIncoming(label) : label || text}
    >
      {(view === "outgoing" || view === "connecting" || active) && (
        <button
          type="button"
          className="call-minimize"
          data-testid="call-minimize"
          aria-label={t.callMinimize}
          onClick={props.onMinimize}
        >
          <MinimizeIcon />
        </button>
      )}
      <div className="call-window-main">
        {label && (
          <>
            <div className="call-avatar" data-testid="call-avatar">
              {callAvatarInitial(label)}
            </div>
            <div className="call-name" data-testid="call-name">
              {label}
            </div>
          </>
        )}
        {active ? (
          <div className="call-status" data-testid="call-active">
            <span className="sr-only">{t.callActive(label)}</span>
            <span className="call-panel-timer" data-testid="call-timer">
              {durationText}
            </span>
          </div>
        ) : view === "ended" ? (
          <div className="call-ended" data-testid="call-ended">
            {text}
          </div>
        ) : view === "notice" ? (
          <div className="call-notice" data-testid="call-notice">
            {text}
          </div>
        ) : (
          <div className="call-status" data-testid={`call-${view}`}>
            {status}
          </div>
        )}
        {showsIpHint(view) && (
          <p className="call-ip-hint" data-testid="call-ip-hint">
            {t.callIpHint}
          </p>
        )}
      </div>
      <div className="call-actions">
        {view === "incoming" && (
          <>
            <button
              type="button"
              className="call-round call-round-end"
              data-testid="call-decline"
              aria-label={t.callDecline}
              onClick={props.onDecline}
            >
              <span className="call-round-icon">
                <PhoneIcon ended />
              </span>
              <span className="call-round-label">{t.callDecline}</span>
            </button>
            <button
              type="button"
              className="call-round call-round-accept"
              data-testid="call-accept"
              aria-label={t.callAccept}
              onClick={props.onAccept}
            >
              <span className="call-round-icon">
                <PhoneIcon />
              </span>
              <span className="call-round-label">{t.callAccept}</span>
            </button>
          </>
        )}
        {view === "outgoing" && endButton(true)}
        {(view === "connecting" || active) && (
          <>
            {muteButton(true)}
            {endButton(true)}
          </>
        )}
        {(view === "ended" || view === "notice") && (
          <button
            type="button"
            className="call-close"
            data-testid="call-close"
            onClick={props.onClose}
          >
            {t.callClose}
          </button>
        )}
      </div>
    </section>
  );
}
