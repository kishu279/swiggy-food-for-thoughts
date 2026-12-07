import { createServer, type Server as HttpServer } from "node:http";
import type { Express } from "express";
import { createApp, type AppDeps } from "./app.js";
import { OffsetClock, systemClock } from "./clock.js";
import { config } from "./config.js";
import { prisma } from "./db/client.js";
import { type EventBus, noopEventBus } from "./domain/events.js";
import { reconcileSlotCounters } from "./domain/slots.js";
import { createLogger } from "./logger.js";
import {
  createRealtimeServer,
  type RealtimeHandle,
} from "./realtime/socket.js";
import { createRedisClient } from "./redis/client.js";
import { createLlmDrafter } from "./risk/llm.js";
import { startRiskInterval } from "./risk/tick.js";
import { createSwiggyAdapter } from "./swiggy/index.js";

export { createApp, type AppDeps } from "./app.js";

export async function createAppWithRealtime(
  deps: Omit<AppDeps, "eventBus">,
): Promise<{
  app: Express;
  httpServer: HttpServer;
  realtime: RealtimeHandle;
}> {
  let activeBus: EventBus = noopEventBus;
  const lazyBus: EventBus = {
    publishOrderStatus: (event) => activeBus.publishOrderStatus(event),
    publishGroupUpdated: (event) => activeBus.publishGroupUpdated(event),
    publishRiskRedirect: (event) => activeBus.publishRiskRedirect(event),
  };

  const app = createApp({ ...deps, eventBus: lazyBus });
  const httpServer = createServer(app);
  const realtime = await createRealtimeServer(httpServer, {
    config: deps.config,
    prisma: deps.prisma,
    logger: deps.logger,
  });
  activeBus = realtime.eventBus;

  return { app, httpServer, realtime };
}

const logger = createLogger(config.LOG_LEVEL);

if (config.NODE_ENV !== "test") {
  const swiggy = createSwiggyAdapter(config.SWIGGY_ADAPTER);
  const redis = createRedisClient(config.REDIS_URL);
  await redis.connect();
  const reconciled = await reconcileSlotCounters(redis, prisma);
  logger.info({ slots: reconciled }, "Reconciled Redis slot counters");
  const clock = new OffsetClock(systemClock);
  const drafter = createLlmDrafter({ config, logger });
  const { httpServer, realtime } = await createAppWithRealtime({
    config,
    prisma,
    redis,
    swiggy,
    clock,
    logger,
    drafter,
  });

  const stopRiskInterval = startRiskInterval({
    prisma,
    redis,
    config,
    clock,
    logger,
    eventBus: realtime.eventBus,
    drafter,
  });

  const shutdown = () => {
    stopRiskInterval();
    void realtime.close().finally(() => {
      httpServer.close();
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  httpServer.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, "Campus Drop API listening");
  });
}
