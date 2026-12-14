import { DomainError } from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import type { Clock } from "./clock.js";
import type { AppConfig } from "./config.js";
import type { EventBus } from "./domain/events.js";
import { createErrorHandler, notFoundHandler } from "./http/error-mapper.js";
import { createApiRouter } from "./http/routes.js";
import type { CampusRedis } from "./redis/client.js";
import type { RiskMessageDrafter } from "./risk/tick.js";
import type { SwiggyPort } from "./swiggy/port.js";

export interface AppDeps {
  config: AppConfig;
  prisma: PrismaClient;
  redis: CampusRedis;
  swiggy: SwiggyPort;
  clock: Clock;
  logger: Logger;
  eventBus?: EventBus;
  drafter?: RiskMessageDrafter;
  rateLimit?: boolean;
}

export function createApp(deps: AppDeps): Express {
  if (deps.config.SWIGGY_ADAPTER === "mcp") {
    throw new DomainError(
      "NOT_SUPPORTED",
      "Swiggy MCP adapter is not verified or supported",
    );
  }

  const app = express();
  app.set("trust proxy", 1);
  app.use(helmet());
  if (deps.config.WEB_ORIGIN) {
    app.use(
      cors({
        origin: deps.config.WEB_ORIGIN,
        credentials: true,
      }),
    );
  }
  app.use(express.json({ limit: "100kb" }));

  const rateLimitEnabled =
    deps.rateLimit ??
    (deps.config.DEPLOY_TARGET === "vercel" ||
      deps.config.NODE_ENV === "production");

  const router = createApiRouter({
    config: deps.config,
    prisma: deps.prisma,
    redis: deps.redis,
    swiggy: deps.swiggy,
    clock: deps.clock,
    logger: deps.logger,
    rateLimitEnabled,
    ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
    ...(deps.drafter ? { drafter: deps.drafter } : {}),
  });

  if (deps.config.API_BASE_PATH) {
    app.use(deps.config.API_BASE_PATH, router);
  } else {
    app.use(router);
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.logger));

  return app;
}
