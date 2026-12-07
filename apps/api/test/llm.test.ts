import { PassThrough } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { createLlmDrafter } from "../src/risk/llm.js";
import { type RiskDraftInput, templateSuggestion } from "../src/risk/tick.js";

function makeAiConfig(overrides?: Record<string, string>) {
  return parseConfig({
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "info",
    DATABASE_URL:
      "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_test?schema=public",
    REDIS_URL: "redis://localhost:6379/1",
    COOKIE_SECRET: "test-cookie-secret-at-least-32-characters-long",
    WEB_ORIGIN: "http://localhost:5173",
    QR_SECRET: "test-qr-secret-at-least-32-characters-long",
    AI_REDIRECT_ENABLED: "true",
    AI_BASE_URL: "https://llm.example.test/v1",
    AI_MODEL: "gpt-test",
    AI_API_KEY: "sk-super-secret-do-not-log",
    AI_TIMEOUT_MS: "50",
    ...overrides,
  });
}

describe("LLM Risk Message Drafter", () => {
  const sampleInput: RiskDraftInput = {
    action: "MOVE_TO_NEAREST_HUB",
    riskBand: "REDIRECT",
    latenessBucket: ">20",
    targetHubName: "Hub B",
  };
  const fallback = templateSuggestion(sampleInput);

  it("T-RK-06 validates JSON, falls back on bad outputs/timeout/non-2xx/flag-off, leaks no PII or API key", async () => {
    const chunks: string[] = [];
    const stream = new PassThrough();
    stream.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
    const spyLogger = pino(
      {
        level: "info",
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
        ],
      },
      stream,
    );

    const capturedBodies: string[] = [];
    const okFetch: typeof fetch = async (_url, init) => {
      capturedBodies.push(String(init?.body ?? ""));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  message: "Quick heads up: your order moved to Hub B.",
                  tone: "urgent",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const enabledConfig = makeAiConfig();
    const okDrafter = createLlmDrafter({
      config: enabledConfig,
      logger: spyLogger,
      fetchFn: okFetch,
    });
    const validRes = await okDrafter.draft(sampleInput);
    expect(validRes).toEqual({
      message: "Quick heads up: your order moved to Hub B.",
      tone: "urgent",
    });

    // Captured request body has no orderId, studentId, or names
    expect(capturedBodies[0]).toContain("MOVE_TO_NEAREST_HUB");
    expect(capturedBodies[0]).not.toMatch(/ord-|stu-|studentId|orderId/i);

    const badPayloads = [
      "not json at all",
      JSON.stringify({ message: "x".repeat(161), tone: "urgent" }),
      JSON.stringify({
        message: "Click https://evil.example/claim now",
        tone: "urgent",
      }),
      JSON.stringify({ message: "Valid length", tone: "angry" }),
    ];

    for (const content of badPayloads) {
      const badDrafter = createLlmDrafter({
        config: enabledConfig,
        logger: spyLogger,
        fetchFn: async () =>
          new Response(
            JSON.stringify({ choices: [{ message: { content } }] }),
            { status: 200 },
          ),
      });
      expect(await badDrafter.draft(sampleInput)).toEqual(fallback);
    }

    // Non-2xx -> fallback
    const httpErrDrafter = createLlmDrafter({
      config: enabledConfig,
      logger: spyLogger,
      fetchFn: async () => new Response("rate limited", { status: 429 }),
    });
    expect(await httpErrDrafter.draft(sampleInput)).toEqual(fallback);

    // Timeout -> fallback
    const timeoutDrafter = createLlmDrafter({
      config: enabledConfig,
      logger: spyLogger,
      fetchFn: (_url, init) =>
        new Promise((_res, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    });
    expect(await timeoutDrafter.draft(sampleInput)).toEqual(fallback);

    // Flag off -> fallback without calling fetch
    let calledWhenOff = false;
    const offDrafter = createLlmDrafter({
      config: makeAiConfig({ AI_REDIRECT_ENABLED: "false" }),
      logger: spyLogger,
      fetchFn: async () => {
        calledWhenOff = true;
        return new Response("", { status: 500 });
      },
    });
    expect(await offDrafter.draft(sampleInput)).toEqual(fallback);
    expect(calledWhenOff).toBe(false);

    // Redaction check: API key never appears in logs
    spyLogger.info(
      {
        apiKey: enabledConfig.AI_API_KEY,
        authorization: `Bearer ${enabledConfig.AI_API_KEY}`,
      },
      "Test redaction",
    );
    const logs = chunks.join("\n");
    expect(logs).not.toContain("sk-super-secret-do-not-log");
  });
});
