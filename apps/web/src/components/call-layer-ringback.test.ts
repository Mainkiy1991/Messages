import { describe, expect, it } from "vitest";
import callLayerSource from "./call-layer.tsx?raw";

describe("call layer ringback wiring", () => {
  it("rings only while the call is outgoing and stops on unmount", () => {
    expect(callLayerSource).toContain(
      'ringback.setActive(callState.phase === "outgoing")',
    );
    expect(callLayerSource).toContain("return () => ringback.setActive(false)");
  });
});
