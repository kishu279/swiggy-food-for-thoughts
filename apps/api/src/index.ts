import type { Server as HttpServer } from "node:http";
import type { Express } from "express";
import type { AppDeps } from "./app.js";
import { OffsetClock, RedisOffsetClock, systemClock } from "./clock.js";
import { config } from "./config.js";
import { prisma } from "./db/client.js";
import { reconcileSlotCounters } from "./domain/slots.js";
import { createLogger } from "./logger.js";
import type { RealtimeHandle } from "./realtime/socket.js";
import { createRedisClient } from "./redis/client.js";
import { createLlmDrafter } from "./risk/llm.js";
import { startRiskInterval } from "./risk/tick.js";
import { createServer, type ServerInstance } from "./server.js";
import { createSwiggyAdapter } from "./swiggy/index.js";

export { createApp, type AppDeps } from "./app.js";
export { createServer, type ServerInstance } from "./server.js";

export async function createAppWithRealtime(
  deps: Omit<AppDeps, "eventBus">,
): Promise<{
  app: Express;
  httpServer: HttpServer;
  realtime: RealtimeHandle;
}> {
  const { app, httpServer, realtime }: ServerInstance =
    await createServer(deps);
  return { app, httpServer, realtime };
}

const logger = createLogger(config.LOG_LEVEL);

if (config.NODE_ENV !== "test") {
  const swiggy = createSwiggyAdapter(config.SWIGGY_ADAPTER);
  const redis = createRedisClient(config.REDIS_URL);
  await redis.connect();
  if (config.DEPLOY_TARGET === "local") {
    const reconciled = await reconcileSlotCounters(redis, prisma);
    logger.info({ slots: reconciled }, "Reconciled Redis slot counters");
  }
  const clock =
    config.DEPLOY_TARGET === "vercel" && config.DEMO_CONTROLS
      ? new RedisOffsetClock(systemClock, redis)
      : new OffsetClock(systemClock);
  const drafter = createLlmDrafter({ config, logger });
  const { httpServer, realtime } = await createServer({
    config,
    prisma,
    redis,
    swiggy,
    clock,
    logger,
    drafter,
  });

  const stopRiskInterval =
    config.RISK_TICK_MODE === "interval"
      ? startRiskInterval({
          prisma,
          redis,
          config,
          clock,
          logger,
          eventBus: realtime.eventBus,
          drafter,
        })
      : () => undefined;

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
