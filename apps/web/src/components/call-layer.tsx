import { useEffect, useRef, useState } from "react";
import type { Strings } from "../i18n.js";
import type { ChatController } from "../lib/chat-controller.js";
import type { CallState } from "../lib/call-machine.js";
import { callWakeLockActive, createScreenWakeLock } from "../lib/wake-lock.js";
import { ringback } from "../lib/ringback.js";
import {
  acceptIncomingCall,
  callPanelMode,
  callTabTitle,
  createPendingCallAccept,
  endReasonKey,
  errorKey,
  formatCallDuration,
  toggleCamera,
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
  const [incomingHasVideo, setIncomingHasVideo] = useState(false);
  const [videoActive, setVideoActive] = useState(false);
  const [remoteVideoActive, setRemoteVideoActive] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const wakeLockManagerRef = useRef<ReturnType<
    typeof createScreenWakeLock
  > | null>(null);
  const controllerRef = useRef(controller);
  const activeStartedRef = useRef<number | null>(null);
  const previousPhaseRef = useRef<CallState["phase"]>("idle");
  const acceptPendingRef = useRef(createPendingCallAccept(setAccepting));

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
    ringback.setActive(callState.phase === "outgoing");
  }, [callState.phase]);

  useEffect(() => {
    return () => ringback.setActive(false);
  }, []);

  useEffect(() => {
    controllerRef.current = controller;
    if (!controller) {
      setCallState(idle);
      setMuted(false);
      setNotice(null);
      setIncomingHasVideo(false);
      setVideoActive(false);
      setRemoteVideoActive(false);
      setCameraEnabled(false);
      previousPhaseRef.current = "idle";
      setMinimized(false);
      return;
    }

    setMuted(false);
    setNotice(null);
    setIncomingHasVideo(false);
    setVideoActive(false);
    setRemoteVideoActive(false);
    setCameraEnabled(false);
    previousPhaseRef.current = "idle";
    setCallState(controller.calls.getState());
    const unsubscribeCalls = controller.subscribeCalls(setCallState);
    const unsubscribeMedia = controller.callMedia.subscribe((event) => {
      if (event.type === "remote_stream") {
        remoteStreamRef.current = event.stream;
        if (remoteVideoRef.current)
          remoteVideoRef.current.srcObject = event.stream;
        if (!audioRef.current) return;
        audioRef.current.srcObject = event.stream;
        void audioRef.current.play().catch(() => undefined);
      } else if (event.type === "error") {
        const key = errorKey(event.error);
        if (key) setNotice(key);
      } else if (event.type === "muted") {
        setMuted(event.muted);
      } else if (event.type === "local_video") {
        localStreamRef.current = event.stream;
        if (localVideoRef.current)
          localVideoRef.current.srcObject = event.stream;
        if (
          event.stream &&
          controllerRef.current?.calls.getState().phase === "outgoing"
        )
          setVideoActive(true);
      } else if (event.type === "camera") {
        setCameraEnabled(event.enabled);
      } else if (event.type === "remote_video") {
        if (!event.active && remoteVideoRef.current)
          remoteVideoRef.current.srcObject = null;
        setRemoteVideoActive(event.active);
      } else if (event.type === "video_declined") {
        setVideoActive(false);
        setRemoteVideoActive(false);
        setCameraEnabled(false);
        setNotice("callVideoDeclined");
      }
    });
    return () => {
      unsubscribeCalls();
      unsubscribeMedia();
      if (audioRef.current) audioRef.current.srcObject = null;
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
      if (localVideoRef.current) localVideoRef.current.srcObject = null;
      remoteStreamRef.current = null;
      localStreamRef.current = null;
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
    if (callState.phase === "incoming") {
      setIncomingHasVideo(controller?.callMedia.incomingHasVideo() ?? false);
    } else if (callState.phase === "active") {
      setVideoActive(controller?.callMedia.hasVideo() ?? false);
      setCameraEnabled(controller?.callMedia.isCameraEnabled() ?? false);
    } else if (callState.phase === "outgoing") {
      setVideoActive(Boolean(localStreamRef.current));
      setCameraEnabled(controller?.callMedia.isCameraEnabled() ?? false);
    } else {
      setIncomingHasVideo(false);
      setVideoActive(false);
      setRemoteVideoActive(false);
      setCameraEnabled(false);
    }
    if (["outgoing", "incoming", "idle", "ended"].includes(callState.phase))
      setMinimized(false);
    if (callState.phase !== "incoming") setAccepting(false);
  }, [callState, onClearStartError]);

  useEffect(() => {
    if (remoteVideoRef.current)
      remoteVideoRef.current.srcObject = remoteStreamRef.current;
    if (localVideoRef.current)
      localVideoRef.current.srcObject = localStreamRef.current;
  }, [videoActive, remoteVideoActive, cameraEnabled]);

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
        incomingText: incomingHasVideo ? t.callIncomingVideo : t.callIncoming,
      });
    } else {
      document.title = t.title;
    }
    return () => {
      document.title = t.title;
    };
  }, [callState, incomingHasVideo, label, t]);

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
          incomingHasVideo={incomingHasVideo}
          videoActive={videoActive}
          remoteVideoActive={remoteVideoActive}
          cameraEnabled={cameraEnabled}
          accepting={accepting}
          reconnecting={
            callState.phase === "active" && callState.reconnecting === true
          }
          remoteVideoRef={remoteVideoRef}
          localVideoRef={localVideoRef}
          onMinimize={() => setMinimized(true)}
          onExpand={() => setMinimized(false)}
          onAccept={() => {
            if (!controller) return;
            void acceptPendingRef.current.run(async () => {
              const result = await controller.callMedia.acceptCall();
              if (controllerRef.current !== controller) return;
              if (!result.ok) {
                const key = errorKey(result.error);
                if (key) setNotice(key);
              }
            });
          }}
          onAcceptVideo={() => {
            if (!controller) return;
            void acceptPendingRef.current.run(async () => {
              const result = await acceptIncomingCall(
                controller.callMedia,
                "video",
              );
              if (controllerRef.current !== controller) return;
              if (!result.ok) {
                const key = errorKey(result.error);
                if (key) setNotice(key);
              }
            });
          }}
          onAcceptAudio={() => {
            if (!controller) return;
            void acceptPendingRef.current.run(async () => {
              const result = await acceptIncomingCall(
                controller.callMedia,
                "audio",
              );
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
          onToggleCamera={() => {
            if (!controller) return;
            void toggleCamera(controller.callMedia, cameraEnabled).then(
              (result) => {
                if (controllerRef.current !== controller) return;
                if (!result.ok) {
                  const key = errorKey(result.error);
                  if (key) setNotice(key);
                }
              },
            );
          }}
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
