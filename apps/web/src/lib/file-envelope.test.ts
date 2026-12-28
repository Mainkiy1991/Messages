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
  it("limits a 300 character name while preserving its short extension", () => {
    const result = sanitizeFileName(`${"x".repeat(296)}.txt`);
    expect(Array.from(result)).toHaveLength(200);
    expect(result).toBe(`${"x".repeat(196)}.txt`);
  });
  it("truncates an overlong extension without exceeding 200 characters", () => {
    const result = sanitizeFileName(`${"x".repeat(180)}.${"e".repeat(119)}`);
    expect(Array.from(result)).toHaveLength(200);
    expect(result).toBe(`${"x".repeat(180)}.${"e".repeat(19)}`);
  });
  it("keeps an emoji whole at the 200 character truncation boundary", () => {
    const result = sanitizeFileName(`${"x".repeat(199)}🙂z`);
    expect(Array.from(result)).toHaveLength(200);
    expect(result).toBe(`${"x".repeat(199)}🙂`);
    expect(result).not.toMatch(/[. ]$/u);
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
