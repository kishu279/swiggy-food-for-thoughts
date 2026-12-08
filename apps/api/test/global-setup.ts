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
}
