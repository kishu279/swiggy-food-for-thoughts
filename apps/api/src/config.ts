import { z } from "zod";

const AiBaseUrlSchema = z
  .string()
  .url("AI_BASE_URL must be a valid URL")
  .refine((raw) => {
    const u = new URL(raw);
    if (u.protocol === "https:") return true;
    if (
      u.protocol === "http:" &&
      (u.hostname === "localhost" || u.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  }, "AI_BASE_URL must use https (or http only for localhost)");

export const EXAMPLE_SECRET_PLACEHOLDERS = new Set([
  "replace-with-32-plus-char-random-secret",
  "replace-with-cookie-secret-32-plus-chars",
  "replace-with-qr-secret-32-plus-chars",
  "replace-with-internal-token-32-plus-chars",
  "replace-with-demo-staff-code",
  "changeme",
  "secret",
  "password",
]);

function isPlaceholderSecret(val: string): boolean {
  const normalized = val.trim().toLowerCase();
  if (EXAMPLE_SECRET_PLACEHOLDERS.has(normalized)) return true;
  return normalized.startsWith("replace-with-");
}

function normalizeBasePath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "/") return "";
  return trimmed.replace(/\/+$/, "");
}

const RawEnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  DEPLOY_TARGET: z.enum(["local", "vercel"]).default("local"),
  API_BASE_PATH: z.string().optional(),
  RISK_TICK_MODE: z.enum(["interval", "lazy", "off"]).optional(),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  REDIS_URL: z.string().min(1, "REDIS_URL is required"),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).optional(),
  COOKIE_SECRET: z
    .string()
    .min(32, "COOKIE_SECRET must be at least 32 characters"),
  WEB_ORIGIN: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
    .pipe(z.string().url("WEB_ORIGIN must be a valid URL").optional()),
  QR_SECRET: z.string().min(32, "QR_SECRET must be at least 32 characters"),
  INTERNAL_TOKEN: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  DEMO_STAFF_CODE: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  QR_GRACE_MINUTES: z.coerce.number().int().nonnegative().default(15),
  HOLD_MINUTES: z.coerce.number().int().positive().default(15),
  MAX_HOLD_MINUTES: z.coerce.number().int().positive().default(30),
  MAINTENANCE_SLOT_DAYS: z.coerce.number().int().min(0).max(14).default(2),
  SWIGGY_ADAPTER: z.enum(["mock", "mcp"]).default("mock"),
  AI_REDIRECT_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  AI_BASE_URL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
    .pipe(AiBaseUrlSchema.optional()),
  AI_MODEL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  AI_API_KEY: z.string().default(""),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  RISK_JOB_INTERVAL_MS: z.coerce.number().int().positive().default(30000),
  DEMO_CONTROLS: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  DEMO_RESET_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

const EnvSchema = RawEnvSchema.transform((data) => ({
  ...data,
  API_BASE_PATH:
    data.API_BASE_PATH !== undefined
      ? normalizeBasePath(data.API_BASE_PATH)
      : data.DEPLOY_TARGET === "vercel"
        ? "/api"
        : "",
  RISK_TICK_MODE:
    data.RISK_TICK_MODE ??
    (data.DEPLOY_TARGET === "vercel" ? "lazy" : "interval"),
  DB_POOL_MAX: data.DB_POOL_MAX ?? (data.DEPLOY_TARGET === "vercel" ? 2 : 5),
})).superRefine((data, ctx) => {
  if (
    data.API_BASE_PATH !== "" &&
    (!data.API_BASE_PATH.startsWith("/") || /\s/.test(data.API_BASE_PATH))
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["API_BASE_PATH"],
      message:
        "API_BASE_PATH must be empty or start with '/' with no whitespace",
    });
  }

  if (data.INTERNAL_TOKEN !== undefined && data.INTERNAL_TOKEN.length < 32) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["INTERNAL_TOKEN"],
      message: "INTERNAL_TOKEN must be at least 32 characters",
    });
  }

  if (data.DEMO_STAFF_CODE !== undefined && data.DEMO_STAFF_CODE.length < 8) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["DEMO_STAFF_CODE"],
      message: "DEMO_STAFF_CODE must be at least 8 characters",
    });
  }

  if (data.DEPLOY_TARGET === "vercel") {
    if (!data.INTERNAL_TOKEN) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["INTERNAL_TOKEN"],
        message: "INTERNAL_TOKEN is required when DEPLOY_TARGET=vercel",
      });
    }
    if (!data.DEMO_STAFF_CODE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DEMO_STAFF_CODE"],
        message: data.DEMO_CONTROLS
          ? "DEMO_STAFF_CODE is required when DEPLOY_TARGET=vercel and DEMO_CONTROLS=true"
          : "DEMO_STAFF_CODE is required when DEPLOY_TARGET=vercel",
      });
    }
  }

  if (data.AI_REDIRECT_ENABLED) {
    if (!data.AI_BASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AI_BASE_URL"],
        message: "AI_BASE_URL is required when AI_REDIRECT_ENABLED is true",
      });
    }
    if (!data.AI_MODEL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AI_MODEL"],
        message: "AI_MODEL is required when AI_REDIRECT_ENABLED is true",
      });
    }
    if (!data.AI_API_KEY || data.AI_API_KEY.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AI_API_KEY"],
        message: "AI_API_KEY is required when AI_REDIRECT_ENABLED is true",
      });
    }
  }

  if (data.NODE_ENV === "production") {
    const secrets: Array<{ name: string; value: string; min: number }> = [
      { name: "COOKIE_SECRET", value: data.COOKIE_SECRET, min: 32 },
      { name: "QR_SECRET", value: data.QR_SECRET, min: 32 },
    ];
    if (data.INTERNAL_TOKEN !== undefined) {
      secrets.push({
        name: "INTERNAL_TOKEN",
        value: data.INTERNAL_TOKEN,
        min: 32,
      });
    }
    if (data.DEMO_STAFF_CODE !== undefined) {
      secrets.push({
        name: "DEMO_STAFF_CODE",
        value: data.DEMO_STAFF_CODE,
        min: 8,
      });
    }
    if (data.AI_API_KEY.trim().length > 0) {
      secrets.push({
        name: "AI_API_KEY",
        value: data.AI_API_KEY.trim(),
        min: 8,
      });
    }

    for (const s of secrets) {
      if (isPlaceholderSecret(s.value)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [s.name],
          message: `${s.name} must not use an example placeholder in production`,
        });
      }
      if (s.value.length < s.min) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [s.name],
          message: `${s.name} must be at least ${s.min} characters in production`,
        });
      }
    }

    const seen = new Map<string, string>();
    for (const s of secrets) {
      const prior = seen.get(s.value);
      if (prior) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [s.name],
          message: `${s.name} must be distinct from ${prior} in production`,
        });
      } else {
        seen.set(s.value, s.name);
      }
    }
  }
});

export type AppConfig = Readonly<z.infer<typeof EnvSchema>>;

export function parseConfig(
  rawEnv: Record<string, string | undefined>,
): AppConfig {
  const result = EnvSchema.safeParse(rawEnv);
  if (!result.success) {
    const summary = result.error.issues
      .map((i) => `${i.path.join(".") || "env"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${summary}`);
  }
  return Object.freeze(result.data);
}

export const config: AppConfig = parseConfig(process.env);
