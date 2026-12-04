import { useEffect, useRef, useState } from "react";
import type { Strings } from "../i18n.js";
import type { ChatController } from "../lib/chat-controller.js";
import type { CallState } from "../lib/call-machine.js";
import {
  callTabTitle,
  endReasonKey,
  errorKey,
  formatCallDuration,
  ipNoticeShouldCancel,
  ipNoticeVisible,
} from "../lib/call-view.js";
import { CallPanel, type CallPanelView } from "./call-panel.js";
import {
  hasSeenCallIpNotice,
  markCallIpNoticeSeen,
} from "../lib/call-ip-notice.js";

export type CallLayerProps = {
  controller: ChatController | null;
  t: Strings;
  label(peerId: string): string;
  startError: string | null;
  onClearStartError(): void;
  ipNoticeOpen: boolean;
  onIpNoticeContinue(): void;
  onIpNoticeCancel(): void;
};

const idle: CallState = { phase: "idle" };

export function CallLayer({
  controller,
  t,
  label,
  startError,
  onClearStartError,
  ipNoticeOpen,
  onIpNoticeContinue,
  onIpNoticeCancel,
}: CallLayerProps) {
  const [callState, setCallState] = useState<CallState>(idle);
  const [muted, setMuted] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [durationText, setDurationText] = useState("0:00");
  const [ipHint, setIpHint] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const controllerRef = useRef(controller);
  const activeStartedRef = useRef<number | null>(null);
  const previousPhaseRef = useRef<CallState["phase"]>("idle");
  const lastIncomingRef = useRef(false);

  useEffect(() => {
    controllerRef.current = controller;
    if (!controller) {
      setCallState(idle);
      setMuted(false);
      setNotice(null);
      previousPhaseRef.current = "idle";
      return;
    }

    setMuted(false);
    setNotice(null);
    previousPhaseRef.current = "idle";
    setCallState(controller.calls.getState());
    const unsubscribeCalls = controller.subscribeCalls(setCallState);
    const unsubscribeMedia = controller.callMedia.subscribe((event) => {
      if (event.type === "remote_stream") {
        if (!audioRef.current) return;
        audioRef.current.srcObject = event.stream;
        void audioRef.current.play().catch(() => undefined);
      } else if (event.type === "error") {
        const key = errorKey(event.error);
        if (key) setNotice(key);
      } else if (event.type === "muted") {
        setMuted(event.muted);
      }
    });
    return () => {
      unsubscribeCalls();
      unsubscribeMedia();
      if (audioRef.current) audioRef.current.srcObject = null;
    };
  }, [controller]);

  useEffect(() => {
    if (
      (callState.phase === "outgoing" || callState.phase === "incoming") &&
      previousPhaseRef.current !== callState.phase
    ) {
      setNotice(null);
      onClearStartError();
    }
    previousPhaseRef.current = callState.phase;
  }, [callState, onClearStartError]);

  useEffect(() => {
    if (callState.phase === "incoming" && !lastIncomingRef.current) {
      setIpHint(!hasSeenCallIpNotice());
    } else if (callState.phase === "idle") {
      setIpHint(false);
    }
    lastIncomingRef.current = callState.phase === "incoming";
    if (ipNoticeShouldCancel(callState.phase, ipNoticeOpen)) onIpNoticeCancel();
  }, [callState.phase, ipNoticeOpen, onIpNoticeCancel]);

  useEffect(() => {
    if (!ipNoticeOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onIpNoticeCancel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [ipNoticeOpen, onIpNoticeCancel]);

  useEffect(() => {
    if (callState.phase !== "active") {
      activeStartedRef.current = null;
      setDurationText("0:00");
      return;
    }
    activeStartedRef.current ??= Date.now();
    const update = () =>
      setDurationText(
        formatCallDuration(Date.now() - activeStartedRef.current!),
      );
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [callState.phase]);

  useEffect(() => {
    if (callState.phase === "incoming") {
      document.title = callTabTitle({
        state: callState,
        label: label(callState.peerId),
        baseTitle: t.title,
        incomingText: t.callIncoming,
      });
    } else {
      document.title = t.title;
    }
    return () => {
      document.title = t.title;
    };
  }, [callState, label, t]);

  const keyText = (key: string | null) => {
    if (!key) return "";
    const value = t[key as keyof Strings];
    return typeof value === "string" ? value : key;
  };
  const statePeer = callState.phase === "idle" ? "" : callState.peerId;
  const visiblePhase = callState.phase !== "idle";
  const view = (
    ipNoticeVisible(callState.phase, ipNoticeOpen)
      ? "ipNotice"
      : visiblePhase
        ? callState.phase
        : notice || startError
          ? "notice"
          : null
  ) as CallPanelView | null;
  const text =
    callState.phase === "ended"
      ? keyText(endReasonKey(callState.reason))
      : keyText(notice) || keyText(startError);

  return (
    <div className="call-layer">
      {view && (
        <CallPanel
          view={view}
          t={t}
          label={statePeer ? label(statePeer) : ""}
          text={text}
          durationText={durationText}
          muted={muted}
          ipHint={ipHint}
          onIpContinue={onIpNoticeContinue}
          onIpCancel={onIpNoticeCancel}
          onAccept={() => {
            if (!controller) return;
            markCallIpNoticeSeen();
            void controller.callMedia.acceptCall().then((result) => {
              if (controllerRef.current !== controller) return;
              if (!result.ok) {
                const key = errorKey(result.error);
                if (key) setNotice(key);
              }
            });
          }}
          onDecline={() => controller?.calls.hangUp()}
          onCancel={() => controller?.calls.hangUp()}
          onHangUp={() => controller?.calls.hangUp()}
          onToggleMute={() => controller?.callMedia.setMuted(!muted)}
          onClose={() => {
            controller?.calls.dismiss();
            setNotice(null);
            onClearStartError();
          }}
        />
      )}
      <audio
        ref={audioRef}
        data-testid="call-audio"
        autoPlay
        playsInline
        className="call-audio"
      />
    </div>
  );
}
