import { describe, expect, it } from "vitest";
import { strings } from "../i18n.js";
import type { CallState } from "./call-machine.js";
import {
  CALL_END_REASONS,
  canStartCall,
  callTabTitle,
  endReasonKey,
  errorKey,
  formatCallDuration,
  ipNoticeShouldCancel,
  ipNoticeVisible,
} from "./call-view.js";

describe("call view helpers", () => {
  it.each([
    [0, "0:00"],
    [999, "0:00"],
    [65000, "1:05"],
    [3599000, "59:59"],
    [3600000, "1:00:00"],
    [-5, "0:00"],
    [Number.NaN, "0:00"],
    [Number.POSITIVE_INFINITY, "0:00"],
  ])("formats %s milliseconds", (ms, expected) => {
    expect(formatCallDuration(ms)).toBe(expected);
  });

  it("maps every distinct end reason to a non-empty string in every language", () => {
    expect(CALL_END_REASONS).toHaveLength(17);
    expect(new Set(CALL_END_REASONS).size).toBe(17);
    for (const reason of CALL_END_REASONS) {
      const key = endReasonKey(reason);
      expect(key).toBe(`callEnd_${reason}`);
      for (const language of ["ru", "en", "uk"] as const) {
        expect(strings[language][key]).toEqual(expect.any(String));
        expect(strings[language][key]).not.toBe("");
      }
    }
  });

  it("maps call errors and keeps every visible error translated", () => {
    const pairs = [
      ["mic_denied", "callErr_micDenied"],
      ["mic_unavailable", "callErr_micUnavailable"],
      ["unsupported", "callErr_unsupported"],
      ["not_connected", "callEnd_connection_lost"],
      ["bad_peer_key", "callEnd_failed"],
      ["too_large", "callEnd_failed"],
      ["negotiation_failed", "callEnd_failed"],
      ["bad_signal", "callEnd_failed"],
      ["ice_failed", "callEnd_failed"],
    ] as const;
    for (const [error, key] of pairs) {
      expect(errorKey(error)).toBe(key);
      for (const language of ["ru", "en", "uk"] as const)
        expect(
          strings[language][key as keyof (typeof strings)["ru"]],
        ).toBeTruthy();
    }
    for (const error of ["already_in_call", "wrong_state", "aborted"])
      expect(errorKey(error)).toBeNull();
    expect(errorKey("что-то_неизвестное")).toBe("callEnd_failed");
  });

  it("allows calls only for a connected peer chat with no running call", () => {
    expect(
      canStartCall({
        isSavedChat: false,
        connectionState: "connected",
        phase: "idle",
      }),
    ).toBe(true);
    expect(
      canStartCall({
        isSavedChat: false,
        connectionState: "connected",
        phase: "ended",
      }),
    ).toBe(true);
    expect(
      canStartCall({
        isSavedChat: true,
        connectionState: "connected",
        phase: "idle",
      }),
    ).toBe(false);
    for (const connectionState of ["offline", "connecting"])
      expect(
        canStartCall({ isSavedChat: false, connectionState, phase: "idle" }),
      ).toBe(false);
    for (const phase of [
      "outgoing",
      "incoming",
      "connecting",
      "active",
    ] as const)
      expect(
        canStartCall({
          isSavedChat: false,
          connectionState: "connected",
          phase,
        }),
      ).toBe(false);
  });

  it("shows the IP notice only when no call is running", () => {
    expect(ipNoticeVisible("idle", true)).toBe(true);
    expect(ipNoticeVisible("ended", true)).toBe(true);
    expect(ipNoticeVisible("outgoing", true)).toBe(false);
    expect(ipNoticeVisible("incoming", true)).toBe(false);
    expect(ipNoticeVisible("connecting", true)).toBe(false);
    expect(ipNoticeVisible("active", true)).toBe(false);
    expect(ipNoticeVisible("idle", false)).toBe(false);
    expect(ipNoticeVisible("ended", false)).toBe(false);
  });

  it("cancels the IP notice only while a call is running", () => {
    expect(ipNoticeShouldCancel("outgoing", true)).toBe(true);
    expect(ipNoticeShouldCancel("incoming", true)).toBe(true);
    expect(ipNoticeShouldCancel("connecting", true)).toBe(true);
    expect(ipNoticeShouldCancel("active", true)).toBe(true);
    expect(ipNoticeShouldCancel("idle", true)).toBe(false);
    expect(ipNoticeShouldCancel("ended", true)).toBe(false);
    for (const phase of [
      "idle",
      "outgoing",
      "incoming",
      "connecting",
      "active",
      "ended",
    ] as const) {
      expect(ipNoticeShouldCancel(phase, false)).toBe(false);
    }
  });

  it("shows an incoming call in the tab title and restores the base title otherwise", () => {
    const state: CallState = {
      phase: "incoming",
      callId: "call",
      peerId: "peer",
    };
    expect(
      callTabTitle({
        state,
        label: "Имя",
        baseTitle: "Messages",
        incomingText: strings.ru.callIncoming,
      }),
    ).toBe("📞 Звонит Имя");
    for (const phase of [
      "idle",
      "outgoing",
      "connecting",
      "active",
      "ended",
    ] as const) {
      const other: CallState =
        phase === "idle"
          ? { phase }
          : phase === "ended"
            ? { phase, callId: "call", peerId: "peer", reason: "completed" }
            : { phase, callId: "call", peerId: "peer" };
      expect(
        callTabTitle({
          state: other,
          label: "Имя",
          baseTitle: "Messages",
          incomingText: strings.ru.callIncoming,
        }),
      ).toBe("Messages");
    }
  });
});
