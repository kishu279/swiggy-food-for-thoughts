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

const ApiBasePathSchema = z
  .string()
  .default("")
  .transform((v) => {
    const trimmed = v.trim();
    if (trimmed === "" || trimmed === "/") return "";
    return trimmed.replace(/\/+$/, "");
  })
  .refine(
    (v) => v === "" || (v.startsWith("/") && !/\s/.test(v)),
    "API_BASE_PATH must be empty or start with '/' with no whitespace",
  );

const EnvSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    API_BASE_PATH: ApiBasePathSchema,
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    REDIS_URL: z.string().min(1, "REDIS_URL is required"),
    COOKIE_SECRET: z
      .string()
      .min(32, "COOKIE_SECRET must be at least 32 characters"),
    WEB_ORIGIN: z
      .string()
      .optional()
      .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
      .pipe(z.string().url("WEB_ORIGIN must be a valid URL").optional()),
    QR_SECRET: z.string().min(32, "QR_SECRET must be at least 32 characters"),
    QR_GRACE_MINUTES: z.coerce.number().int().nonnegative().default(15),
    HOLD_MINUTES: z.coerce.number().int().positive().default(15),
    MAX_HOLD_MINUTES: z.coerce.number().int().positive().default(30),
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
  })
  .superRefine((data, ctx) => {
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
