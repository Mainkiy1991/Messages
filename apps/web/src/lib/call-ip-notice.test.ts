import { describe, expect, it } from "vitest";
import {
  CALL_IP_NOTICE_KEY,
  hasSeenCallIpNotice,
  markCallIpNoticeSeen,
} from "./call-ip-notice.js";

describe("call IP notice preference", () => {
  it("returns false for empty storage", () => {
    const values = new Map<string, string>();
    expect(
      hasSeenCallIpNotice({ getItem: (key) => values.get(key) ?? null }),
    ).toBe(false);
  });

  it("writes the exact seen value and reads it back", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    markCallIpNoticeSeen(storage);
    expect(hasSeenCallIpNotice(storage)).toBe(true);
    expect([...values.entries()]).toEqual([[CALL_IP_NOTICE_KEY, "1"]]);
  });

  it.each(["0", "true", ""])("does not treat %j as seen", (value) => {
    expect(hasSeenCallIpNotice({ getItem: () => value })).toBe(false);
  });

  it("handles storage exceptions safely", () => {
    const storage = {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
    };
    expect(hasSeenCallIpNotice(storage)).toBe(false);
    expect(() => markCallIpNoticeSeen(storage)).not.toThrow();
  });
});
