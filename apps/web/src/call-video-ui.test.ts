import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import mainSource from "./main.tsx?raw";

const styleSource = readFileSync(
  new URL("./style.css", import.meta.url),
  "utf8",
);

describe("video call header and styles", () => {
  it("starts video with the dedicated button and shares call availability", () => {
    expect(mainSource).toContain("async function startCallTo(");
    expect(mainSource).toContain("video = false");
    expect(mainSource).toContain("startCall(peerId, { video })");
    expect(mainSource).toContain('data-testid="call-video-button"');
    expect(mainSource).toContain("void startCallTo(activePeer, true)");
    expect(mainSource).toMatch(
      /data-testid="call-video-button"[\s\S]*?disabled=\{[\s\S]*?canStartCall/,
    );
  });

  it("keeps remote video uncropped and mirrors the local preview", () => {
    expect(styleSource).toContain("object-fit: contain;");
    expect(styleSource).toContain("width: 96px;");
    expect(styleSource).toContain("height: 128px;");
    expect(styleSource).toContain("transform: scaleX(-1);");
  });
});
