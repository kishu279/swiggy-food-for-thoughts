import { createApp } from "./app.js";
import { systemClock } from "./clock.js";
import { config } from "./config.js";
import { prisma } from "./db/client.js";
import { createLogger } from "./logger.js";
import { createSwiggyAdapter } from "./swiggy/index.js";

export { createApp, type AppDeps } from "./app.js";

const logger = createLogger(config.LOG_LEVEL);

if (config.NODE_ENV !== "test") {
  const swiggy = createSwiggyAdapter(config.SWIGGY_ADAPTER);
  const app = createApp({
    config,
    prisma,
    swiggy,
    clock: systemClock,
    logger,
  });

  app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, "Campus Drop API listening");
  });
}
