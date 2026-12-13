import { describe, expect, it } from "vitest";
import { canReplyTo, makeReplyPreview } from "./reply.js";

describe("makeReplyPreview", () => {
  it("trims and collapses whitespace including line breaks", () => {
    expect(makeReplyPreview(" \n first\t\n second \r ")).toBe("first second");
    expect(makeReplyPreview(" \t\n ")).toBe("");
  });

  it("limits output to 120 Unicode code points without splitting emoji", () => {
    const preview = makeReplyPreview(`${"a".repeat(119)}😀tail`);
    expect(Array.from(preview)).toHaveLength(120);
    expect(preview).toBe(`${"a".repeat(119)}😀`);
    expect(makeReplyPreview("😀".repeat(121))).toBe("😀".repeat(120));
  });
});

describe("canReplyTo", () => {
  const message = {
    id: "server-row",
    text: "message",
  };

  it("allows an ordinary message with a server ID", () => {
    expect(canReplyTo(message)).toBe(true);
  });

  it.each([
    ["deleted", { deleted: true }],
    ["decrypt failure", { decryptFailed: true }],
    ["empty text", { text: " \n " }],
    [
      "not yet assigned a server ID",
      { id: "client-id", clientMsgId: "client-id" },
    ],
    ["missing ID", { id: "" }],
  ])("rejects a message that is %s", (_reason, overrides) => {
    expect(canReplyTo({ ...message, ...overrides })).toBe(false);
  });
});
