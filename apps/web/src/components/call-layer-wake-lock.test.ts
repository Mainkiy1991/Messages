import { describe, expect, it } from "vitest";
import callLayerSource from "./call-layer.tsx?raw";

describe("call layer wake lock wiring", () => {
  it("keeps the screen awake from the call layer", () => {
    expect(callLayerSource).toContain("createScreenWakeLock");
    expect(callLayerSource).toContain("callWakeLockActive");
    expect(callLayerSource).toContain(
      "setActive(callWakeLockActive(callState.phase))",
    );
    expect(callLayerSource).toContain("dispose(");
  });
});
