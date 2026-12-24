import { describe, expect, it } from "vitest";
import { CallRecorder } from "./call-recorder.js";

const outgoing = (kind: "audio" | "video" = "audio") => ({
  phase: "outgoing" as const,
  callId: "call-1",
  peerId: "peer-1",
  kind,
});

describe("CallRecorder", () => {
  it.each([
    ["cancelled", "missed"],
    ["missed", "missed"],
    ["no_answer", "missed"],
    ["connect_timeout", "missed"],
    ["peer_offline", "missed"],
    ["connection_lost", "missed"],
    ["offline", "missed"],
    ["busy", "missed"],
    ["rejected_elsewhere", "missed"],
    ["taken_elsewhere", "missed"],
    ["rejected", "declined"],
    ["not_allowed", undefined],
    ["rate_limited", undefined],
    ["clock", undefined],
    ["gone", undefined],
    ["failed", undefined],
  ] as const)("maps %s", (reason, outcome) => {
    const recorder = new CallRecorder();
    recorder.transition(outgoing("video"), 0);
    const result = recorder.transition(
      { phase: "ended", callId: "call-1", peerId: "peer-1", reason },
      100,
    );
    if (outcome)
      expect(result).toEqual({
        peerId: "peer-1",
        call: { kind: "video", outcome },
      });
    else expect(result).toBeUndefined();
  });

  it("records connected duration once and ignores ended to idle", () => {
    const recorder = new CallRecorder();
    recorder.transition(outgoing(), 0);
    recorder.transition(
      { phase: "connecting", callId: "call-1", peerId: "peer-1" },
      5,
    );
    recorder.transition(
      { phase: "active", callId: "call-1", peerId: "peer-1" },
      1_000,
    );
    expect(
      recorder.transition(
        {
          phase: "ended",
          callId: "call-1",
          peerId: "peer-1",
          reason: "completed",
        },
        4_999,
      ),
    ).toEqual({
      peerId: "peer-1",
      call: { kind: "audio", outcome: "done", durationSec: 3 },
    });
    expect(recorder.transition({ phase: "idle" }, 5_000)).toBeUndefined();
  });

  it("records accepted but never active as failed, and own reset as missed", () => {
    const accepted = new CallRecorder();
    accepted.transition(outgoing(), 0);
    accepted.transition(
      { phase: "connecting", callId: "call-1", peerId: "peer-1" },
      1,
    );
    expect(accepted.transition({ phase: "idle" }, 2)?.call).toEqual({
      kind: "audio",
      outcome: "failed",
    });

    const reset = new CallRecorder();
    reset.transition(outgoing(), 0);
    expect(reset.transition({ phase: "idle" }, 2)?.call).toEqual({
      kind: "audio",
      outcome: "missed",
    });
  });

  it.each(["failed", "gone", "rate_limited", "clock"] as const)(
    "records active calls as done when ended with %s",
    (reason) => {
      const recorder = new CallRecorder();
      recorder.transition(outgoing(), 0);
      recorder.transition(
        { phase: "active", callId: "call-1", peerId: "peer-1" },
        1_000,
      );
      expect(
        recorder.transition(
          { phase: "ended", callId: "call-1", peerId: "peer-1", reason },
          4_999,
        ),
      ).toEqual({
        peerId: "peer-1",
        call: { kind: "audio", outcome: "done", durationSec: 3 },
      });
    },
  );

  it("records a connecting call ended with failed as failed", () => {
    const recorder = new CallRecorder();
    recorder.transition(outgoing(), 0);
    recorder.transition(
      { phase: "connecting", callId: "call-1", peerId: "peer-1" },
      1,
    );
    expect(
      recorder.transition(
        {
          phase: "ended",
          callId: "call-1",
          peerId: "peer-1",
          reason: "failed",
        },
        2,
      ),
    ).toEqual({ peerId: "peer-1", call: { kind: "audio", outcome: "failed" } });
  });

  it("ignores incoming calls", () => {
    const recorder = new CallRecorder();
    expect(
      recorder.transition({
        phase: "incoming",
        callId: "call-1",
        peerId: "peer-1",
      }),
    ).toBeUndefined();
    expect(
      recorder.transition({
        phase: "ended",
        callId: "call-1",
        peerId: "peer-1",
        reason: "missed",
      }),
    ).toBeUndefined();
  });

  it("clamps duration to a whole second and one day", () => {
    const recorder = new CallRecorder();
    recorder.transition(outgoing(), 0);
    recorder.transition(
      { phase: "active", callId: "call-1", peerId: "peer-1" },
      100,
    );
    expect(
      recorder.transition(
        {
          phase: "ended",
          callId: "call-1",
          peerId: "peer-1",
          reason: "completed",
        },
        90_000_000,
      )?.call,
    ).toEqual({ kind: "audio", outcome: "done", durationSec: 86400 });
  });
});
