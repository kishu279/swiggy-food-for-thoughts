import {
  type RedirectSuggestion,
  RedirectSuggestionSchema,
} from "@campus-drop/shared";
import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import {
  type RiskDraftInput,
  type RiskMessageDrafter,
  templateSuggestion,
} from "./tick.js";

export type LlmPort = RiskMessageDrafter;

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
}

export function createLlmDrafter(deps: {
  config: AppConfig;
  logger: Logger;
  fetchFn?: typeof fetch;
}): LlmPort {
  const doFetch = deps.fetchFn ?? fetch;

  return {
    async draft(input: RiskDraftInput): Promise<RedirectSuggestion> {
      const fallback = templateSuggestion(input);
      if (
        !deps.config.AI_REDIRECT_ENABLED ||
        !deps.config.AI_BASE_URL ||
        !deps.config.AI_MODEL ||
        !deps.config.AI_API_KEY
      ) {
        return fallback;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, deps.config.AI_TIMEOUT_MS);

      try {
        const endpoint = `${deps.config.AI_BASE_URL.replace(/\/$/, "")}/chat/completions`;
        const promptPayload = {
          action: input.action,
          riskBand: input.riskBand,
          latenessBucket: input.latenessBucket,
          ...(input.targetHubName
            ? { targetHubName: input.targetHubName }
            : {}),
        };

        const response = await doFetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${deps.config.AI_API_KEY}`,
          },
          body: JSON.stringify({
            model: deps.config.AI_MODEL,
            temperature: 0.2,
            messages: [
              {
                role: "system",
                content:
                  'Return strict JSON only: {"message": string (<=160 chars, no URLs), "tone": "neutral"|"urgent"}. Do not change the action.',
              },
              {
                role: "user",
                content: JSON.stringify(promptPayload),
              },
            ],
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          deps.logger.warn(
            { status: response.status },
            "LLM draft returned non-2xx; using template fallback",
          );
          return fallback;
        }

        const data = (await response.json()) as ChatCompletionResponse;
        const rawContent = data.choices?.[0]?.message?.content;
        if (typeof rawContent !== "string") {
          return fallback;
        }

        const parsedJson = JSON.parse(rawContent) as unknown;
        const validated = RedirectSuggestionSchema.safeParse(parsedJson);
        if (!validated.success) {
          deps.logger.warn(
            "LLM draft failed zod validation; using template fallback",
          );
          return fallback;
        }

        return validated.data;
      } catch (err) {
        deps.logger.warn(
          { errName: err instanceof Error ? err.name : "UnknownError" },
          "LLM draft failed or timed out; using template fallback",
        );
        return fallback;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
