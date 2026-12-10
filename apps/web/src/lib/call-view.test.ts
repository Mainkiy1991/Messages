import { describe, expect, it, vi } from "vitest";
import { strings } from "../i18n.js";
import type { CallState } from "./call-machine.js";
import {
  CALL_END_REASONS,
  acceptIncomingCall,
  callAvatarInitial,
  callPanelMode,
  canStartCall,
  canMinimizeCall,
  callTabTitle,
  createPendingCallAccept,
  endReasonKey,
  errorKey,
  formatCallDuration,
  showsIpHint,
  toggleCamera,
} from "./call-view.js";

describe("call view helpers", () => {
  it("allows only one pending incoming acceptance", async () => {
    let resolve!: (value: { ok: true }) => void;
    const action = vi.fn(
      () =>
        new Promise<{ ok: true }>((done) => {
          resolve = done;
        }),
    );
    const secondAction = vi.fn(async () => ({ ok: true }) as const);
    const pending = vi.fn();
    const { run } = createPendingCallAccept(pending);

    const first = run(action);
    const second = run(secondAction);
    expect(action).toHaveBeenCalledOnce();
    expect(secondAction).not.toHaveBeenCalled();
    expect(pending).toHaveBeenCalledWith(true);

    resolve({ ok: true });
    await first;
    await second;
    expect(pending).toHaveBeenLastCalledWith(false);
  });

  it("maps incoming call choices to the requested media mode", async () => {
    const acceptCall = vi.fn(async () => ({ ok: true }) as const);
    const callMedia = { acceptCall, setCameraEnabled: vi.fn() };

    await acceptIncomingCall(callMedia, "video");
    expect(acceptCall).toHaveBeenLastCalledWith({ video: true });

    await acceptIncomingCall(callMedia, "audio");
    expect(acceptCall).toHaveBeenLastCalledWith({ video: false });
  });

  it("toggles camera state", async () => {
    const setCameraEnabled = vi.fn(async () => ({ ok: true }) as const);
    const callMedia = { acceptCall: vi.fn(), setCameraEnabled };

    await toggleCamera(callMedia, true);
    expect(setCameraEnabled).toHaveBeenLastCalledWith(false);

    await toggleCamera(callMedia, false);
    expect(setCameraEnabled).toHaveBeenLastCalledWith(true);
  });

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
      ["camera_denied", "callErr_cameraDenied"],
      ["camera_unavailable", "callErr_cameraUnavailable"],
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

  it("gets a locale uppercase initial by Unicode code point", () => {
    expect(callAvatarInitial("Ярослав")).toBe("Я");
    expect(callAvatarInitial("alice")).toBe("A");
    expect(callAvatarInitial("  bob")).toBe("B");
    expect(callAvatarInitial("")).toBe("?");
    expect(callAvatarInitial("   ")).toBe("?");
    expect(callAvatarInitial("😀x")).toBe("😀");
  });

  it("allows minimizing only calls in progress", () => {
    for (const phase of ["outgoing", "connecting", "active"] as const)
      expect(canMinimizeCall(phase)).toBe(true);
    for (const phase of ["idle", "incoming", "ended"] as const)
      expect(canMinimizeCall(phase)).toBe(false);
  });

  it("chooses strip mode only when a running call was minimized", () => {
    expect(callPanelMode("active", true)).toBe("strip");
    expect(callPanelMode("active", false)).toBe("window");
    expect(callPanelMode("incoming", true)).toBe("window");
    expect(callPanelMode("ended", true)).toBe("window");
    expect(callPanelMode("outgoing", true)).toBe("strip");
  });

  it("shows the IP hint before and during connection setup", () => {
    for (const view of ["incoming", "outgoing", "connecting"] as const)
      expect(showsIpHint(view)).toBe(true);
    for (const view of ["active", "ended", "notice"] as const)
      expect(showsIpHint(view)).toBe(false);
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
