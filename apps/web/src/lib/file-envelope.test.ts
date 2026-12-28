import { describe, expect, it } from "vitest";
import {
  decodeFileEnvelope,
  encodeFileEnvelope,
  FILE_MAX_BYTES,
  sanitizeFileName,
} from "./file-envelope.js";

describe("file envelope", () => {
  it("round trips a sanitized offer", () => {
    const decoded = decodeFileEnvelope(
      encodeFileEnvelope({
        v: 1,
        type: "offer",
        name: "  report?.txt. ",
        size: 12,
      }),
      "offer",
    );
    expect(decoded).toEqual({
      v: 1,
      type: "offer",
      name: "report_.txt",
      size: 12,
    });
  });
  it("cleans unsafe and long names while preserving the extension", () => {
    expect(sanitizeFileName("a/\u202Ebc\u0000.txt")).toBe("a_bc.txt");
    expect(sanitizeFileName(`${"x".repeat(205)}.txt`)).toBe(
      `${"x".repeat(196)}.txt`,
    );
    expect(sanitizeFileName("...  ")).toBe("file");
  });
  it("rejects invalid sizes, extra fields and a mismatched type", () => {
    for (const size of [0, 1.5, FILE_MAX_BYTES + 1])
      expect(() =>
        decodeFileEnvelope(
          encodeFileEnvelope({ v: 1, type: "offer", name: "x", size }),
          "offer",
        ),
      ).toThrow();
    for (const json of [
      '{"v":1,"type":"offer","name":"x","size":1,"extra":true}',
      '{"v":1,"type":"cancel"}',
    ])
      expect(() =>
        decodeFileEnvelope(new TextEncoder().encode(json), "offer"),
      ).toThrow();
  });
});
