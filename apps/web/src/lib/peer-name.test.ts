import { describe, expect, it } from "vitest";
import { peerDisplay } from "./peer-name.js";

const id = "0123456789abcdef".repeat(4);
const otherId = "fedcba9876543210".repeat(4);

describe("peerDisplay", () => {
  it("uses my contact name before the peer's own profile name", () => {
    expect(
      peerDisplay(
        id,
        { [id]: "My name" },
        { [id]: { name: "Their name", about: "" } },
      ),
    ).toEqual({ label: "My name", tail: id.slice(-10), source: "contact" });
  });
  it("uses the peer's own profile name with source profile when I have no contact name", () => {
    expect(
      peerDisplay(id, {}, { [id]: { name: "Their name", about: "" } }),
    ).toEqual({ label: "Their name", tail: id.slice(-10), source: "profile" });
  });
  it("falls back to the last 10 characters of the ID", () => {
    expect(peerDisplay(id, {}, {})).toEqual({
      label: id.slice(-10),
      tail: id.slice(-10),
      source: "id",
    });
  });
  it("treats an empty contact name as missing", () => {
    expect(
      peerDisplay(id, { [id]: "" }, { [id]: { name: "Their name", about: "" } })
        .source,
    ).toBe("profile");
  });
  it("ignores an empty profile name", () => {
    expect(
      peerDisplay(id, {}, { [id]: { name: "", about: "About" } }).source,
    ).toBe("id");
  });
  it("does not use another peer's profile", () => {
    expect(
      peerDisplay(id, {}, { [otherId]: { name: "Other", about: "" } }),
    ).toEqual({ label: id.slice(-10), tail: id.slice(-10), source: "id" });
  });
});
