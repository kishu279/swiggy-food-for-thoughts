import { z } from "zod";

const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  REDIS_URL: z.string().min(1, "REDIS_URL is required"),
  COOKIE_SECRET: z
    .string()
    .min(32, "COOKIE_SECRET must be at least 32 characters"),
  WEB_ORIGIN: z.string().url("WEB_ORIGIN must be a valid URL"),
  QR_SECRET: z.string().min(32, "QR_SECRET must be at least 32 characters"),
  QR_GRACE_MINUTES: z.coerce.number().int().nonnegative().default(15),
  HOLD_MINUTES: z.coerce.number().int().positive().default(15),
  MAX_HOLD_MINUTES: z.coerce.number().int().positive().default(30),
  SWIGGY_ADAPTER: z.enum(["mock", "mcp"]).default("mock"),
  AI_REDIRECT_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  ANTHROPIC_API_KEY: z.string().default(""),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  RISK_JOB_INTERVAL_MS: z.coerce.number().int().positive().default(30000),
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
