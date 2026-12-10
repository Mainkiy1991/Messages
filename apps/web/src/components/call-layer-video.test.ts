import { describe, expect, it } from "vitest";
import callLayerSource from "./call-layer.tsx?raw";

describe("call layer video wiring", () => {
  it("passes each incoming choice to its matching accept callback", () => {
    expect(callLayerSource).toMatch(
      /onAcceptVideo=\{\(\) => \{[\s\S]*?acceptIncomingCall\(controller\.callMedia, "video"\)/u,
    );
    expect(callLayerSource).toMatch(
      /onAcceptAudio=\{\(\) => \{[\s\S]*?acceptIncomingCall\(controller\.callMedia, "audio"\)/u,
    );
  });
});
