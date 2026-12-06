import { useEffect, useRef, useState } from "react";
import type { Strings } from "../i18n.js";
import type { ChatController } from "../lib/chat-controller.js";
import type { CallState } from "../lib/call-machine.js";
import { callWakeLockActive, createScreenWakeLock } from "../lib/wake-lock.js";
import {
  callPanelMode,
  callTabTitle,
  endReasonKey,
  errorKey,
  formatCallDuration,
} from "../lib/call-view.js";
import { CallPanel, type CallPanelView } from "./call-panel.js";

export type CallLayerProps = {
  controller: ChatController | null;
  t: Strings;
  label(peerId: string): string;
  startError: string | null;
  onClearStartError(): void;
};

const idle: CallState = { phase: "idle" };

export function CallLayer({
  controller,
  t,
  label,
  startError,
  onClearStartError,
}: CallLayerProps) {
  const [callState, setCallState] = useState<CallState>(idle);
  const [muted, setMuted] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [durationText, setDurationText] = useState("0:00");
  const [minimized, setMinimized] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const wakeLockManagerRef = useRef<ReturnType<
    typeof createScreenWakeLock
  > | null>(null);
  const controllerRef = useRef(controller);
  const activeStartedRef = useRef<number | null>(null);
  const previousPhaseRef = useRef<CallState["phase"]>("idle");

  useEffect(() => {
    const manager = createScreenWakeLock();
    wakeLockManagerRef.current = manager;
    return () => {
      manager.dispose();
      wakeLockManagerRef.current = null;
    };
  }, []);

  useEffect(() => {
    wakeLockManagerRef.current?.setActive(callWakeLockActive(callState.phase));
  }, [callState.phase]);

  useEffect(() => {
    controllerRef.current = controller;
    if (!controller) {
      setCallState(idle);
      setMuted(false);
      setNotice(null);
      previousPhaseRef.current = "idle";
      setMinimized(false);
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
    if (["outgoing", "incoming", "idle", "ended"].includes(callState.phase))
      setMinimized(false);
  }, [callState, onClearStartError]);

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
    visiblePhase ? callState.phase : notice || startError ? "notice" : null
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
          mode={callPanelMode(callState.phase, minimized)}
          t={t}
          label={statePeer ? label(statePeer) : ""}
          text={text}
          durationText={durationText}
          muted={muted}
          onMinimize={() => setMinimized(true)}
          onExpand={() => setMinimized(false)}
          onAccept={() => {
            if (!controller) return;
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
