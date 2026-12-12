import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { Redis } from "ioredis";
import pg from "pg";

const DEFAULT_TEST_DB_URL =
  "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_test?schema=public";

export default async function setup(): Promise<void> {
  try {
    process.loadEnvFile(resolve(process.cwd(), "../../.env"));
  } catch {
    // .env optional in CI
  }

  const testDbUrl = process.env.TEST_DATABASE_URL || DEFAULT_TEST_DB_URL;
  process.env.TEST_DATABASE_URL = testDbUrl;

  const parsed = new URL(testDbUrl);
  const dbName = parsed.pathname.replace(/^\//, "");
  if (!dbName.endsWith("_test")) {
    throw new Error(
      `Refusing to migrate or truncate non-test database "${dbName}" (must end with "_test")`,
    );
  }

  const devRedisUrl = process.env.REDIS_URL || "redis://localhost:6379";
  const testRedisUrl = process.env.TEST_REDIS_URL || "redis://localhost:6379/1";
  const devRedisDb = Number(
    new URL(devRedisUrl).pathname.replace(/^\//, "") || "0",
  );
  const testRedisDb = Number(
    new URL(testRedisUrl).pathname.replace(/^\//, "") || "0",
  );
  if (devRedisDb === testRedisDb) {
    throw new Error(
      `Refusing to FLUSHDB: TEST_REDIS_URL DB index (${testRedisDb}) must differ from REDIS_URL (${devRedisDb})`,
    );
  }
  process.env.TEST_REDIS_URL = testRedisUrl;
  process.env.DATABASE_URL ||= testDbUrl;
  process.env.REDIS_URL ||= testRedisUrl;
  process.env.WEB_ORIGIN ||= "http://localhost:5173";
  process.env.COOKIE_SECRET ||=
    "test-cookie-secret-at-least-32-characters-long";
  process.env.QR_SECRET ||= "test-qr-secret-at-least-32-characters-long";

  const adminUrl = new URL(testDbUrl);
  adminUrl.pathname = "/postgres";

  const client = new pg.Client({ connectionString: adminUrl.toString() });
  try {
    await client.connect();
  } catch {
    throw new Error(
      `Postgres not reachable at ${parsed.host}; run docker compose up -d`,
    );
  }
  try {
    const res = await client.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [dbName],
    );
    if (res.rowCount === 0) {
      await client.query(`CREATE DATABASE "${dbName}"`);
    }
  } finally {
    await client.end();
  }

  const redisParsed = new URL(testRedisUrl);
  const redis = new Redis(testRedisUrl, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: true,
  });
  redis.on("error", () => {});
  try {
    await redis.connect();
    await redis.ping();
  } catch {
    throw new Error(
      `Redis not reachable at ${redisParsed.host}; run docker compose up -d`,
    );
  } finally {
    redis.disconnect();
  }

  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: testDbUrl },
    stdio: "inherit",
  });

  // Also bootstrap isolated simulation database & Redis index for T-SIM-* inside pnpm check
  const simDbUrl =
    process.env.SIM_DATABASE_URL ||
    "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_sim?schema=public";
  const simParsed = new URL(simDbUrl);
  const simDbName = simParsed.pathname.replace(/^\//, "");
  if (!simDbName.endsWith("_sim")) {
    throw new Error(
      `Refusing to migrate non-sim database "${simDbName}" (must end with "_sim")`,
    );
  }
  const e2eRedisUrl = process.env.E2E_REDIS_URL || "redis://localhost:6379/2";
  const simRedisUrl = process.env.SIM_REDIS_URL || "redis://localhost:6379/3";
  const e2eRedisDb = Number(
    new URL(e2eRedisUrl).pathname.replace(/^\//, "") || "0",
  );
  const simRedisDb = Number(
    new URL(simRedisUrl).pathname.replace(/^\//, "") || "0",
  );
  if (
    simRedisDb === devRedisDb ||
    simRedisDb === testRedisDb ||
    simRedisDb === e2eRedisDb
  ) {
    throw new Error(
      `Refusing sim setup: SIM_REDIS_URL DB index (${simRedisDb}) must differ from dev (${devRedisDb}), test (${testRedisDb}), and e2e (${e2eRedisDb})`,
    );
  }
  process.env.SIM_DATABASE_URL = simDbUrl;
  process.env.SIM_REDIS_URL = simRedisUrl;

  const simAdminUrl = new URL(simDbUrl);
  simAdminUrl.pathname = "/postgres";
  const simClient = new pg.Client({ connectionString: simAdminUrl.toString() });
  await simClient.connect();
  try {
    const exists = await simClient.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [simDbName],
    );
    if (exists.rowCount === 0) {
      await simClient.query(`CREATE DATABASE "${simDbName}"`);
    }
  } finally {
    await simClient.end();
  }

  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: simDbUrl },
    stdio: "inherit",
  });
}
