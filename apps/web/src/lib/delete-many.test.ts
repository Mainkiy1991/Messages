import { describe, expect, it } from "vitest";
import { deleteManyInOrder, type DeleteManyItemResult } from "./delete-many.js";

describe("deleteManyInOrder", () => {
  it("calls deleteMessage one by one in the given order", async () => {
    const calls: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const result = await deleteManyInOrder(["row-1", "row-2", "row-3"], {
      deleteMessage: async (id) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        calls.push(id);
        await Promise.resolve();
        inFlight--;
        return { ok: true };
      },
    });
    expect(calls).toEqual(["row-1", "row-2", "row-3"]);
    expect(maxInFlight).toBe(1);
    expect(result).toEqual({ status: "done", remainingIds: [] });
  });

  it("skips rows that are already gone and continues", async () => {
    const calls: string[] = [];
    const results: Record<string, DeleteManyItemResult> = {
      "row-1": { ok: false, error: "unknown_message" },
      "row-2": { ok: true },
      "row-3": { ok: false, error: "not_deletable" },
    };
    const result = await deleteManyInOrder(["row-1", "row-2", "row-3"], {
      deleteMessage: async (id) => {
        calls.push(id);
        return results[id]!;
      },
    });
    expect(calls).toEqual(["row-1", "row-2", "row-3"]);
    expect(result).toEqual({ status: "done", remainingIds: [] });
  });

  it("stops on another error and keeps the failed row and the rest", async () => {
    const calls: string[] = [];
    const result = await deleteManyInOrder(["row-1", "row-2", "row-3"], {
      deleteMessage: async (id) => {
        calls.push(id);
        return id === "row-2"
          ? { ok: false, error: "server_unavailable" }
          : { ok: true };
      },
    });
    expect(calls).toEqual(["row-1", "row-2"]);
    expect(result).toEqual({
      status: "failed",
      remainingIds: ["row-2", "row-3"],
    });
  });

  it("stops before the next request when cancelled", async () => {
    const calls: string[] = [];
    let cancelled = false;
    const result = await deleteManyInOrder(["row-1", "row-2", "row-3"], {
      deleteMessage: async (id) => {
        calls.push(id);
        cancelled = true;
        return { ok: true };
      },
      isCancelled: () => cancelled,
    });
    expect(calls).toEqual(["row-1"]);
    expect(result).toEqual({
      status: "cancelled",
      remainingIds: ["row-2", "row-3"],
    });
  });

  it("does not send anything when cancelled before the first request", async () => {
    const calls: string[] = [];
    const result = await deleteManyInOrder(["row-1", "row-2"], {
      deleteMessage: async (id) => {
        calls.push(id);
        return { ok: true };
      },
      isCancelled: () => true,
    });
    expect(calls).toEqual([]);
    expect(result).toEqual({
      status: "cancelled",
      remainingIds: ["row-1", "row-2"],
    });
  });
});
