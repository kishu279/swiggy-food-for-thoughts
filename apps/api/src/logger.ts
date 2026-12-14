import pino, { type Logger } from "pino";

export function createLogger(level: string): Logger {
  return pino({
    level,
    redact: [
      "req.headers.cookie",
      "req.headers.authorization",
      "authorization",
      "*.authorization",
      "apiKey",
      "*.apiKey",
      "AI_API_KEY",
      "*.AI_API_KEY",
      "token",
      "*.token",
      "internalToken",
      "*.internalToken",
      "INTERNAL_TOKEN",
      "*.INTERNAL_TOKEN",
      "staffCode",
      "*.staffCode",
      "DEMO_STAFF_CODE",
      "*.DEMO_STAFF_CODE",
      "note",
      "*.note",
    ],
  });
}
