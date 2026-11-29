import { useRef } from "react";

export type PopstateDecisionInput = {
  restoring: boolean;
  stateHasKey: boolean;
  closing: boolean;
};

export function popstateDecision({
  restoring,
  stateHasKey,
  closing,
}: PopstateDecisionInput): "ignore" | "try-step" | "close" {
  if (restoring && stateHasKey) return "ignore";
  if (closing) return "close";
  return "try-step";
}

type HistoryWindowOptions = {
  key: "contacts" | "newChat" | "profile";
  stepBack: () => boolean;
  onClosed: () => void;
};

export function useHistoryWindow({
  key,
  stepBack,
  onClosed,
}: HistoryWindowOptions) {
  const openRef = useRef(false);
  const historyRef = useRef(false);
  const closingRef = useRef(false);
  const restoringRef = useRef(false);
  const stepBackRef = useRef(stepBack);
  const onClosedRef = useRef(onClosed);
  stepBackRef.current = stepBack;
  onClosedRef.current = onClosed;

  function closeWindow() {
    openRef.current = false;
    historyRef.current = false;
    closingRef.current = false;
    restoringRef.current = false;
    onClosedRef.current();
  }

  return {
    isOpen: () => openRef.current,
    open() {
      if (openRef.current) return;
      window.history.pushState(
        { ...(window.history.state ?? {}), [key]: true },
        "",
        window.location.href,
      );
      historyRef.current = true;
      openRef.current = true;
    },
    adoptEntry() {
      openRef.current = true;
      historyRef.current = true;
      closingRef.current = false;
      restoringRef.current = false;
    },
    releaseEntry() {
      openRef.current = false;
      historyRef.current = false;
      closingRef.current = false;
      restoringRef.current = false;
    },
    close() {
      if (
        historyRef.current &&
        (window.history.state as Record<string, unknown> | null)?.[key]
      ) {
        closingRef.current = true;
        window.history.back();
        return;
      }
      closeWindow();
    },
    handlePopState(event: PopStateEvent) {
      if (!openRef.current) return false;
      const decision = popstateDecision({
        restoring: restoringRef.current,
        stateHasKey: Boolean(
          (event.state as Record<string, unknown> | null)?.[key],
        ),
        closing: closingRef.current,
      });
      if (decision === "ignore") {
        restoringRef.current = false;
        return true;
      }
      if (decision === "try-step" && stepBackRef.current()) {
        restoringRef.current = true;
        window.history.forward();
        return true;
      }
      closeWindow();
      return true;
    },
    reset() {
      openRef.current = false;
      historyRef.current = false;
      closingRef.current = false;
      restoringRef.current = false;
    },
    entryReplacedByChat() {
      historyRef.current = false;
    },
  };
}
