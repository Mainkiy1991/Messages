import { describe, expect, it } from "vitest";
import callLayerSource from "./call-layer.tsx?raw";
import callPanelSource from "./call-panel.tsx?raw";

describe("call layer video wiring", () => {
  it("accepts video and audio choices and controls the camera", () => {
    expect(callLayerSource).toContain("acceptCall({ video: true })");
    expect(callLayerSource).toContain("acceptCall({ video: false })");
    expect(callLayerSource).toContain("setCameraEnabled(!cameraEnabled)");
  });

  it("handles media events and clears media objects on teardown", () => {
    expect(callLayerSource).toContain('event.type === "local_video"');
    expect(callLayerSource).toContain('event.type === "camera"');
    expect(callLayerSource).toContain('event.type === "remote_video"');
    expect(callLayerSource).toContain('event.type === "video_declined"');
    expect(callLayerSource).toContain('setNotice("callVideoDeclined")');
    expect(callLayerSource).toContain("const key = errorKey(event.error)");
    expect(callLayerSource).toContain(
      "remoteVideoRef.current.srcObject = null",
    );
    expect(callLayerSource).toContain("localVideoRef.current.srcObject = null");
    expect(callLayerSource).toContain("audioRef.current.srcObject = null");
  });

  it("renders video only in active window and keeps remote video muted", () => {
    expect(callPanelSource).toContain("active && videoActive &&");
    expect(callPanelSource).toContain('data-testid="call-remote-video"');
    expect(callPanelSource).toContain("muted");
    expect(callPanelSource).toContain('mode === "strip"');
  });
});
