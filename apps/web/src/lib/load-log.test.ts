import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api.js";
import { getLoadFailures, recordLoadFailure } from "./load-log.js";

const storage = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  clear: () => storage.clear(),
};
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: localStorageStub,
});

const failure = (error: unknown, at: number) =>
  recordLoadFailure({
    at,
    what: "session",
    error,
    durationMs: 12,
    online: true,
    visible: true,
    ws: "offline",
  });

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("load failure log", () => {
  it("keeps only the 20 newest records", () => {
    for (let at = 1; at <= 25; at++) failure(new Error(), at);
    expect(getLoadFailures()).toHaveLength(20);
    expect(getLoadFailures()[0]?.at).toBe(6);
    expect(getLoadFailures()[19]?.at).toBe(25);
  });

  it("treats malformed storage as empty", () => {
    localStorage.setItem("messages.loadFailures", "not json");
    expect(getLoadFailures()).toEqual([]);
  });

  it("does not throw when storage reads or writes throw", () => {
    vi.spyOn(localStorageStub, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(getLoadFailures()).toEqual([]);
    vi.restoreAllMocks();
    vi.spyOn(localStorageStub, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => failure(new Error(), 1)).not.toThrow();
  });

  it("classifies timeout, network, HTTP, and other failures", () => {
    failure(new ApiError(0, "network_timeout"), 1);
    failure(new TypeError("offline"), 2);
    failure(new ApiError(503, "unavailable"), 3);
    failure(new Error("private detail"), 4);
    expect(getLoadFailures().map(({ kind, status }) => [kind, status])).toEqual(
      [
        ["timeout", undefined],
        ["network", undefined],
        ["http", 503],
        ["other", undefined],
      ],
    );
    expect(localStorage.getItem("messages.loadFailures")).not.toContain(
      "private detail",
    );
  });
});
