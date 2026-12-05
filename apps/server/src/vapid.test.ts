import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { generateVapidKeys } from "./vapid.js";

const databaseUrl = "postgresql://user:password@localhost/messages";

describe("generateVapidKeys", () => {
  it("generates a key pair accepted by loadConfig", () => {
    const keys = generateVapidKeys();
    expect(
      loadConfig({
        DATABASE_URL: databaseUrl,
        ...{
          VAPID_PUBLIC_KEY: keys.publicKey,
          VAPID_PRIVATE_KEY: keys.privateKey,
        },
      }).VAPID,
    ).toMatchObject(keys);
  });
  it("generates a different pair each time", () => {
    expect(generateVapidKeys()).not.toEqual(generateVapidKeys());
  });
});
