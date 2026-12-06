import { createApp } from "./app.js";
import { systemClock } from "./clock.js";
import { config } from "./config.js";
import { prisma } from "./db/client.js";
import { reconcileSlotCounters } from "./domain/slots.js";
import { createLogger } from "./logger.js";
import { createRedisClient } from "./redis/client.js";
import { createSwiggyAdapter } from "./swiggy/index.js";

export { createApp, type AppDeps } from "./app.js";

const logger = createLogger(config.LOG_LEVEL);

if (config.NODE_ENV !== "test") {
  const swiggy = createSwiggyAdapter(config.SWIGGY_ADAPTER);
  const redis = createRedisClient(config.REDIS_URL);
  await redis.connect();
  const reconciled = await reconcileSlotCounters(redis, prisma);
  logger.info({ slots: reconciled }, "Reconciled Redis slot counters");
  const app = createApp({
    config,
    prisma,
    redis,
    swiggy,
    clock: systemClock,
    logger,
  });

  app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, "Campus Drop API listening");
  });
}
