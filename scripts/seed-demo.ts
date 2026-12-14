import { systemClock } from "../apps/api/src/clock.js";
import { config } from "../apps/api/src/config.js";
import { prisma } from "../apps/api/src/db/client.js";
import { runMaintenance } from "../apps/api/src/domain/maintenance.js";
import { createRedisClient } from "../apps/api/src/redis/client.js";

async function main(): Promise<void> {
  const redis = createRedisClient(config.REDIS_URL);
  await redis.connect();
  try {
    const summary = await runMaintenance({
      prisma,
      redis,
      clock: systemClock,
      daysAhead: config.MAINTENANCE_SLOT_DAYS,
    });
    console.log(JSON.stringify({ ok: true, ...summary }));
  } finally {
    await Promise.allSettled([redis.quit(), prisma.$disconnect()]);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
