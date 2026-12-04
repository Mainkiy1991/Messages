import type { Strings } from "../i18n.js";

export type CallPanelView =
  | "incoming"
  | "outgoing"
  | "connecting"
  | "active"
  | "ended"
  | "notice"
  | "ipNotice";

export type CallPanelProps = {
  view: CallPanelView;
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
  onIpContinue(): void;
  onIpCancel(): void;
  ipHint?: boolean;
};

export function CallPanel(props: CallPanelProps) {
  const { view, t, label, text, durationText, muted } = props;
  const button = (
    testId: string,
    title: string,
    onClick: () => void,
    className = "secondary",
    pressed?: boolean,
  ) => (
    <button
      type="button"
      className={className}
      data-testid={testId}
      onClick={onClick}
      aria-pressed={pressed}
    >
      {title}
    </button>
  );

  return (
    <section
      className="call-panel"
      data-testid="call-panel"
      role={
        view === "incoming" || view === "ipNotice" ? "alertdialog" : "status"
      }
      aria-live={
        view === "incoming" || view === "ipNotice" ? undefined : "polite"
      }
      aria-label={
        view === "incoming"
          ? t.callIncoming(label)
          : view === "ipNotice"
            ? t.callIpTitle
            : undefined
      }
    >
      {view === "incoming" && (
        <>
          <div className="call-panel-title" data-testid="call-incoming">
            {t.callIncoming(label)}
          </div>
          {props.ipHint === true && (
            <p
              className="call-panel-text call-ip-hint"
              data-testid="call-ip-hint"
            >
              {t.callIpHintIncoming}
            </p>
          )}
          <div className="call-panel-actions">
            {button("call-accept", t.callAccept, props.onAccept, "primary")}
            {button("call-decline", t.callDecline, props.onDecline)}
          </div>
        </>
      )}
      {view === "outgoing" && (
        <>
          <div className="call-panel-title" data-testid="call-outgoing">
            {t.callOutgoing(label)}
          </div>
          <div className="call-panel-actions">
            {button("call-cancel", t.callCancel, props.onCancel)}
          </div>
        </>
      )}
      {view === "connecting" && (
        <>
          <div className="call-panel-title" data-testid="call-connecting">
            {t.callConnecting(label)}
          </div>
          <div className="call-panel-actions">
            {button(
              "call-mute",
              muted ? t.callUnmute : t.callMute,
              props.onToggleMute,
              "secondary",
              muted,
            )}
            {button("call-hangup", t.callHangUp, props.onHangUp)}
          </div>
        </>
      )}
      {view === "active" && (
        <>
          <div className="call-panel-title" data-testid="call-active">
            {t.callActive(label)}
          </div>
          <div className="call-panel-timer" data-testid="call-timer">
            {durationText}
          </div>
          <div className="call-panel-actions">
            {button(
              "call-mute",
              muted ? t.callUnmute : t.callMute,
              props.onToggleMute,
              "secondary",
              muted,
            )}
            {button("call-hangup", t.callHangUp, props.onHangUp)}
          </div>
        </>
      )}
      {view === "ended" && (
        <>
          <div className="call-panel-title" data-testid="call-ended">
            {text}
          </div>
          <div className="call-panel-actions">
            {button("call-close", t.callClose, props.onClose)}
          </div>
        </>
      )}
      {view === "notice" && (
        <>
          <div className="call-panel-title" data-testid="call-notice">
            {text}
          </div>
          <div className="call-panel-actions">
            {button("call-close", t.callClose, props.onClose)}
          </div>
        </>
      )}
      {view === "ipNotice" && (
        <div data-testid="call-ip-notice">
          <div className="call-panel-title">{t.callIpTitle}</div>
          <p className="call-panel-text">{t.callIpBody}</p>
          <div className="call-panel-actions">
            {button(
              "call-ip-continue",
              t.callIpContinue,
              props.onIpContinue,
              "primary",
            )}
            {button("call-ip-cancel", t.cancel, props.onIpCancel)}
          </div>
        </div>
      )}
    </section>
  );
}
