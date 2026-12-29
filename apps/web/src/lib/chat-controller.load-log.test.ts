import { describe, expect, it, vi } from "vitest";
import { deriveKeys } from "@messages/crypto";
import { DeviceRevokedError } from "./api.js";
import {
  ChatController,
  type ChatControllerDependencies,
} from "./chat-controller.js";
import type { ServerSession } from "../session.js";

const keys = deriveKeys(
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);
const userId = "ab".repeat(32);
const session: ServerSession = {
  token: "token",
  expiresAt: "2099-01-01",
  userId,
};

function controller(
  deps: Partial<ChatControllerDependencies> = {},
  withSession = true,
) {
  let now = 100;
  const recordLoadFailure = vi.fn();
  const value = new ChatController(keys, userId, withSession ? session : null, {
    login: async () => {
      now = 140;
      throw new TypeError("offline");
    },
    socketFactory: () => ({
      send: () => {},
      close: () => {},
      addEventListener: () => {},
    }),
    now: () => {
      const result = now;
      now += 25;
      return result;
    },
    recordLoadFailure,
    getConversations: async () => ({ conversations: [] }),
    getContacts: async () => ({ version: "0", blob: null }),
    ...deps,
  });
  return { value, recordLoadFailure };
}

describe("chat controller load failure logging", () => {
  it("records session, conversations, and contacts failures with duration", async () => {
    const sessionFailure = controller({}, false);
    await (
      sessionFailure.value as unknown as { loadAccountData(): Promise<void> }
    ).loadAccountData();
    expect(sessionFailure.recordLoadFailure).toHaveBeenCalledWith(
      expect.objectContaining({ what: "session", durationMs: 40 }),
    );

    const conversationsFailure = controller({
      getConversations: async () => {
        throw new TypeError("offline");
      },
    });
    await (
      conversationsFailure.value as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token");
    expect(conversationsFailure.recordLoadFailure).toHaveBeenCalledWith(
      expect.objectContaining({ what: "conversations", durationMs: 25 }),
    );

    const contactsFailure = controller({
      getContacts: async () => {
        throw new TypeError("offline");
      },
    });
    await (
      contactsFailure.value as unknown as {
        loadContacts(token: string): Promise<void>;
      }
    ).loadContacts("token");
    expect(contactsFailure.recordLoadFailure).toHaveBeenCalledWith(
      expect.objectContaining({ what: "contacts", durationMs: 25 }),
    );
  });

  it("does not record revoked device failures or successful loads", async () => {
    const revoked = controller({
      getContacts: async () => {
        throw new DeviceRevokedError();
      },
    });
    await (
      revoked.value as unknown as {
        loadContacts(token: string): Promise<void>;
      }
    ).loadContacts("token");
    expect(revoked.recordLoadFailure).not.toHaveBeenCalled();

    const success = controller();
    await (
      success.value as unknown as {
        loadConversations(token: string): Promise<void>;
      }
    ).loadConversations("token");
    await (
      success.value as unknown as {
        loadContacts(token: string): Promise<void>;
      }
    ).loadContacts("token");
    expect(success.recordLoadFailure).not.toHaveBeenCalled();
  });
});
