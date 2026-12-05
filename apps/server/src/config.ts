import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  HOST: z.string().min(1).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1).optional(),
  ALLOWED_ORIGINS: z.string().optional(),
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  VAPID_PUBLIC_KEY: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined),
  VAPID_PRIVATE_KEY: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined),
  VAPID_SUBJECT: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined),
});

const allowedOriginError =
  "ALLOWED_ORIGINS must contain origins like https://example.com";

function normalizeOrigin(value: string): string {
  const trimmed = value.trim();
  if (!/^https?:\/\/[^/?#]+\/?$/iu.test(trimmed))
    throw new Error(allowedOriginError);
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(allowedOriginError);
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.href !== `${url.origin}/`
  ) {
    throw new Error(allowedOriginError);
  }
  return url.origin;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const result = schema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid server configuration: ${issues}`);
  }
  const parsed = result.data;
  const production = parsed.NODE_ENV === "production";
  const hasPublicKey = parsed.VAPID_PUBLIC_KEY !== undefined;
  const hasPrivateKey = parsed.VAPID_PRIVATE_KEY !== undefined;
  if (hasPublicKey !== hasPrivateKey) {
    throw new Error(
      "Invalid server configuration: VAPID public and private keys must be configured together",
    );
  }
  let VAPID: { publicKey: string; privateKey: string; subject: string } | null =
    null;
  if (hasPublicKey && hasPrivateKey) {
    const publicKey = parsed.VAPID_PUBLIC_KEY!;
    const privateKey = parsed.VAPID_PRIVATE_KEY!;
    const validBase64Url = (value: string) => /^[A-Za-z0-9_-]+$/u.test(value);
    let publicBytes: Buffer | null = null;
    let privateBytes: Buffer | null = null;
    if (validBase64Url(publicKey))
      publicBytes = Buffer.from(publicKey, "base64url");
    if (validBase64Url(privateKey))
      privateBytes = Buffer.from(privateKey, "base64url");
    if (
      !publicBytes ||
      publicBytes.length !== 65 ||
      publicBytes[0] !== 0x04 ||
      !privateBytes ||
      privateBytes.length !== 32
    ) {
      throw new Error("Invalid server configuration: malformed VAPID keys");
    }
    const subject =
      parsed.VAPID_SUBJECT ?? "https://github.com/Mainkiy1991/Messages";
    if (!subject.startsWith("https://") && !subject.startsWith("mailto:")) {
      throw new Error(
        "Invalid server configuration: VAPID_SUBJECT must start with https:// or mailto:",
      );
    }
    VAPID = { publicKey, privateKey, subject };
  }
  if (production && !parsed.DATABASE_URL)
    throw new Error(
      "Invalid server configuration: DATABASE_URL is required in production",
    );
  const origins = [
    ...new Set(
      (parsed.ALLOWED_ORIGINS ?? (production ? "" : "http://localhost:5173"))
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean)
        .map(normalizeOrigin),
    ),
  ];
  if (production && origins.length === 0)
    throw new Error(
      "Invalid server configuration: ALLOWED_ORIGINS is required in production",
    );
  return {
    HOST: parsed.HOST ?? (production ? "0.0.0.0" : "127.0.0.1"),
    PORT: parsed.PORT,
    DATABASE_URL: parsed.DATABASE_URL ?? "",
    ALLOWED_ORIGINS: origins,
    TRUST_PROXY: parsed.TRUST_PROXY,
    VAPID,
  };
}
