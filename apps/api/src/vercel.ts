import { OffsetClock, RedisOffsetClock, systemClock } from "./clock.js";
import { config } from "./config.js";
import { prisma } from "./db/client.js";
import { createLogger } from "./logger.js";
import { createRedisClient } from "./redis/client.js";
import { createLlmDrafter } from "./risk/llm.js";
import { createServer } from "./server.js";
import { createSwiggyAdapter } from "./swiggy/index.js";
import { attachVercelUrlRewriter } from "./vercel-url.js";

const logger = createLogger(config.LOG_LEVEL);
const swiggy = createSwiggyAdapter(config.SWIGGY_ADAPTER);
const redis = createRedisClient(config.REDIS_URL);
await redis.connect();

const clock = config.DEMO_CONTROLS
  ? new RedisOffsetClock(systemClock, redis)
  : new OffsetClock(systemClock);
const drafter = createLlmDrafter({ config, logger });

const { httpServer } = await createServer({
  config,
  prisma,
  redis,
  swiggy,
  clock,
  logger,
  drafter,
});

attachVercelUrlRewriter(httpServer, config.API_BASE_PATH);

export default httpServer;
