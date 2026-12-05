import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

const databaseUrl = "postgresql://user:password@localhost/messages";

describe("loadConfig", () => {
  it("uses development defaults", () => {
    expect(loadConfig({ DATABASE_URL: databaseUrl })).toMatchObject({
      HOST: "127.0.0.1",
      PORT: 3000,
      TRUST_PROXY: false,
      ALLOWED_ORIGINS: ["http://localhost:5173"],
    });
  });
  it("uses production defaults and parses allowed origins", () => {
    expect(
      loadConfig({
        NODE_ENV: "production",
        DATABASE_URL: databaseUrl,
        ALLOWED_ORIGINS: "https://site.example, https://preview.example",
        TRUST_PROXY: "true",
      }),
    ).toMatchObject({
      HOST: "0.0.0.0",
      ALLOWED_ORIGINS: ["https://site.example", "https://preview.example"],
      TRUST_PROXY: true,
    });
  });
  it("removes a trailing slash from an allowed origin", () => {
    expect(
      loadConfig({
        DATABASE_URL: databaseUrl,
        ALLOWED_ORIGINS: "https://site.onrender.com/",
      }).ALLOWED_ORIGINS,
    ).toEqual(["https://site.onrender.com"]);
  });
  it("trims whitespace and newlines around comma-separated origins", () => {
    expect(
      loadConfig({
        DATABASE_URL: databaseUrl,
        ALLOWED_ORIGINS:
          "  https://site.onrender.com/ ,\n  https://preview.example  ",
      }).ALLOWED_ORIGINS,
    ).toEqual(["https://site.onrender.com", "https://preview.example"]);
  });
  it("rejects paths, queries, and hashes without exposing the input", () => {
    for (const value of [
      "https://site.onrender.com/app",
      "https://site.onrender.com/.",
      "https://site.onrender.com?x=1",
      "https://site.onrender.com#section",
    ]) {
      let message = "";
      try {
        loadConfig({ DATABASE_URL: databaseUrl, ALLOWED_ORIGINS: value });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain(
        "ALLOWED_ORIGINS must contain origins like https://example.com",
      );
      expect(message).not.toContain(value);
    }
  });
  it.each(["site.onrender.com", "ftp://site.onrender.com"])(
    "rejects an origin with an unsupported or missing scheme: %s",
    (value) => {
      expect(() =>
        loadConfig({ DATABASE_URL: databaseUrl, ALLOWED_ORIGINS: value }),
      ).toThrow(
        "ALLOWED_ORIGINS must contain origins like https://example.com",
      );
    },
  );
  it("removes duplicate origins after normalization", () => {
    expect(
      loadConfig({
        DATABASE_URL: databaseUrl,
        ALLOWED_ORIGINS:
          "https://site.onrender.com/, https://SITE.onrender.com",
      }).ALLOWED_ORIGINS,
    ).toEqual(["https://site.onrender.com"]);
  });
  it("accepts an explicit host", () => {
    expect(
      loadConfig({ DATABASE_URL: databaseUrl, HOST: "0.0.0.0", PORT: "8080" }),
    ).toMatchObject({ HOST: "0.0.0.0", PORT: 8080 });
  });
  it.each(["DATABASE_URL", "ALLOWED_ORIGINS"])(
    "requires %s in production without exposing values",
    (key) => {
      const env = {
        NODE_ENV: "production",
        DATABASE_URL: databaseUrl,
        ALLOWED_ORIGINS: "https://site.example",
      };
      delete env[key as keyof typeof env];
      expect(() => loadConfig(env)).toThrow(`${key} is required in production`);
      expect(() => loadConfig(env)).not.toThrow(/postgresql|site\.example/u);
    },
  );
  it("has no VAPID config by default", () => {
    expect(loadConfig({ DATABASE_URL: databaseUrl }).VAPID).toBeNull();
  });
  it("parses a valid VAPID key pair with the default subject", () => {
    const publicBytes = randomBytes(65);
    publicBytes[0] = 0x04;
    const publicKey = publicBytes.toString("base64url");
    const privateKey = randomBytes(32).toString("base64url");
    expect(
      loadConfig({
        DATABASE_URL: databaseUrl,
        VAPID_PUBLIC_KEY: publicKey,
        VAPID_PRIVATE_KEY: privateKey,
      }).VAPID,
    ).toEqual({
      publicKey,
      privateKey,
      subject: "https://github.com/Mainkiy1991/Messages",
    });
  });
  it("rejects a VAPID key without its pair", () => {
    expect(() =>
      loadConfig({
        DATABASE_URL: databaseUrl,
        VAPID_PUBLIC_KEY: randomBytes(65).toString("base64url"),
      }),
    ).toThrow("VAPID public and private keys must be configured together");
  });
  it("rejects malformed VAPID keys", () => {
    const goodPublic = Buffer.concat([
      Buffer.from([4]),
      randomBytes(64),
    ]).toString("base64url");
    const goodPrivate = randomBytes(32).toString("base64url");
    for (const [publicKey, privateKey] of [
      [randomBytes(64).toString("base64url"), goodPrivate],
      [
        Buffer.concat([Buffer.from([3]), randomBytes(64)]).toString(
          "base64url",
        ),
        goodPrivate,
      ],
      [goodPublic, randomBytes(31).toString("base64url")],
      [goodPublic + "!", goodPrivate],
      [goodPublic + "=", goodPrivate],
    ]) {
      let message = "";
      try {
        loadConfig({
          DATABASE_URL: databaseUrl,
          VAPID_PUBLIC_KEY: publicKey,
          VAPID_PRIVATE_KEY: privateKey,
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain("malformed VAPID keys");
      expect(message).not.toContain(publicKey);
      expect(message).not.toContain(privateKey);
    }
  });
  it("rejects an invalid VAPID subject", () => {
    const publicKey = Buffer.concat([
      Buffer.from([4]),
      randomBytes(64),
    ]).toString("base64url");
    const privateKey = randomBytes(32).toString("base64url");
    for (const subject of ["http://example.com", "example.com"])
      expect(() =>
        loadConfig({
          DATABASE_URL: databaseUrl,
          VAPID_PUBLIC_KEY: publicKey,
          VAPID_PRIVATE_KEY: privateKey,
          VAPID_SUBJECT: subject,
        }),
      ).toThrow("VAPID_SUBJECT");
  });
  it("accepts https and mailto VAPID subjects", () => {
    const publicKey = Buffer.concat([
      Buffer.from([4]),
      randomBytes(64),
    ]).toString("base64url");
    const privateKey = randomBytes(32).toString("base64url");
    for (const subject of ["https://example.com", "mailto:admin@example.com"])
      expect(
        loadConfig({
          DATABASE_URL: databaseUrl,
          VAPID_PUBLIC_KEY: publicKey,
          VAPID_PRIVATE_KEY: privateKey,
          VAPID_SUBJECT: subject,
        }).VAPID?.subject,
      ).toBe(subject);
  });
  it("treats empty VAPID variables as unset", () => {
    expect(
      loadConfig({
        DATABASE_URL: databaseUrl,
        VAPID_PUBLIC_KEY: " \n",
        VAPID_PRIVATE_KEY: "\t",
        VAPID_SUBJECT: "  ",
      }).VAPID,
    ).toBeNull();
  });
  it("trims whitespace and newlines around VAPID values", () => {
    const publicKey = Buffer.concat([
      Buffer.from([4]),
      randomBytes(64),
    ]).toString("base64url");
    const privateKey = randomBytes(32).toString("base64url");
    const subject = "mailto:admin@example.com";
    expect(
      loadConfig({
        DATABASE_URL: databaseUrl,
        VAPID_PUBLIC_KEY: " \n" + publicKey + "\t",
        VAPID_PRIVATE_KEY: "\r\n" + privateKey + " ",
        VAPID_SUBJECT: "\n" + subject + " \r",
      }).VAPID,
    ).toEqual({ publicKey, privateKey, subject });
  });
  it("rejects a VAPID key paired with an empty one", () => {
    const publicKey = Buffer.concat([
      Buffer.from([4]),
      randomBytes(64),
    ]).toString("base64url");
    expect(() =>
      loadConfig({
        DATABASE_URL: databaseUrl,
        VAPID_PUBLIC_KEY: publicKey,
        VAPID_PRIVATE_KEY: "\n ",
      }),
    ).toThrow("VAPID public and private keys must be configured together");
  });
});
