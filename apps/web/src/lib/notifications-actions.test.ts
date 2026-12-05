import { describe, expect, it, vi } from "vitest";
import type { Language } from "../i18n.js";
import type { PushStatus } from "./push.js";
import {
  disableNotifications,
  enableNotifications,
  runBusy,
} from "./notifications-actions.js";

const status = (serverEnabled = true): PushStatus => ({
  support: "supported",
  permission: "granted",
  serverEnabled,
  subscribed: false,
});
describe("notification actions", () => {
  it("passes the interface language when enabling", async () => {
    let language: Language | undefined;
    const client = {
      enable: vi.fn(async (lang: Language) => {
        language = lang;
        return "enabled" as const;
      }),
      status: vi.fn(async () => status()),
    };
    await enableNotifications(client, "uk");
    expect(language).toBe("uk");
  });
  it("returns the message and a refreshed status after enabling", async () => {
    const calls: string[] = [];
    const refreshed = status(false);
    const client = {
      enable: vi.fn(async () => {
        calls.push("enable");
        return "failed" as const;
      }),
      status: vi.fn(async () => {
        calls.push("status");
        return refreshed;
      }),
    };
    const result = await enableNotifications(client, "en");
    expect(calls).toEqual(["enable", "status"]);
    expect(result).toEqual({ message: "failed", status: refreshed });
  });
  it("returns no message after a successful enable", async () => {
    const refreshed = status();
    const result = await enableNotifications(
      { enable: async () => "enabled", status: async () => refreshed },
      "ru",
    );
    expect(result).toEqual({ message: null, status: refreshed });
  });
  it("reloads the status after disabling and clears the message", async () => {
    const calls: string[] = [];
    const refreshed = status(false);
    const result = await disableNotifications({
      disable: async () => {
        calls.push("disable");
      },
      status: async () => {
        calls.push("status");
        return refreshed;
      },
    });
    expect(calls).toEqual(["disable", "status"]);
    expect(result).toEqual({ message: null, status: refreshed });
  });
  it("keeps the busy flag on while the action runs and clears it afterwards", async () => {
    const values: boolean[] = [];
    await runBusy(
      (value) => values.push(value),
      () => true,
      async () => {
        expect(values.at(-1)).toBe(true);
      },
    );
    expect(values).toEqual([true, false]);
  });
  it("does not touch the busy flag after unmount", async () => {
    const values: boolean[] = [];
    let mounted = true;
    await runBusy(
      (value) => values.push(value),
      () => mounted,
      async () => {
        mounted = false;
      },
    );
    expect(values).toEqual([true]);
  });
  it("clears the busy flag and swallows a failing action", async () => {
    const values: boolean[] = [];
    await expect(
      runBusy(
        (value) => values.push(value),
        () => true,
        async () => {
          throw new Error("failed");
        },
      ),
    ).resolves.toBeUndefined();
    expect(values).toEqual([true, false]);
  });
});
