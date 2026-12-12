import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  assertSimIsolation,
  extractRedisDbIndex,
} from "../apps/api/src/sim/isolation.js";
import { resolveE2eEnv } from "./e2e-harness.js";

const requireFromApi = createRequire(
  resolve(process.cwd(), "apps/api/package.json"),
);
const { Redis } = requireFromApi("ioredis") as typeof import("ioredis");
const pg = requireFromApi("pg") as typeof import("pg");

export interface SimEnvConfig {
  simDbUrl: string;
  simDbName: string;
  simRedisUrl: string;
  simRedisDbIndex: number;
  devRedisDbIndex: number;
  testRedisDbIndex: number;
  e2eRedisDbIndex: number;
  evidenceOut: string | undefined;
}

const DEFAULT_SIM_DB_URL =
  "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_sim?schema=public";
const DEFAULT_SIM_REDIS_URL = "redis://localhost:6379/3";

function validatePostgresUrl(raw: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${label} must be a valid URL (received "${raw}")`);
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error(`${label} must use postgresql:// scheme`);
  }
  return parsed;
}

function validateRedisUrl(raw: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${label} must be a valid URL (received "${raw}")`);
  }
  if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
    throw new Error(`${label} must use redis:// or rediss:// scheme`);
  }
  return parsed;
}

export function resolveSimEnv(): SimEnvConfig {
  try {
    process.loadEnvFile(resolve(process.cwd(), ".env"));
  } catch {
    // .env optional
  }

  const rawSimDb = process.env.SIM_DATABASE_URL?.trim() || DEFAULT_SIM_DB_URL;
  const rawSimRedis =
    process.env.SIM_REDIS_URL?.trim() || DEFAULT_SIM_REDIS_URL;

  validatePostgresUrl(rawSimDb, "SIM_DATABASE_URL");
  validateRedisUrl(rawSimRedis, "SIM_REDIS_URL");

  const devRedisUrl = process.env.REDIS_URL?.trim() || "redis://localhost:6379";
  const testRedisUrl =
    process.env.TEST_REDIS_URL?.trim() || "redis://localhost:6379/1";
  const e2eEnv = resolveE2eEnv();

  const devRedisDbIndex = extractRedisDbIndex(devRedisUrl);
  const testRedisDbIndex = extractRedisDbIndex(testRedisUrl);
  const e2eRedisDbIndex = extractRedisDbIndex(e2eEnv.e2eRedisUrl);

  const isolation = assertSimIsolation({
    databaseUrl: rawSimDb,
    redisUrl: rawSimRedis,
    forbiddenRedisIndexes: [devRedisDbIndex, testRedisDbIndex, e2eRedisDbIndex],
  });

  // Ensure config.ts singleton has minimal valid fallback env vars if .env is absent (e.g. CI without .env)
  process.env.DATABASE_URL ||= rawSimDb;
  process.env.REDIS_URL ||= devRedisUrl;
  process.env.WEB_ORIGIN ||= e2eEnv.webOrigin;
  process.env.COOKIE_SECRET ||= e2eEnv.cookieSecret;
  process.env.QR_SECRET ||= e2eEnv.qrSecret;

  const rawEvidenceOut = process.env.EVIDENCE_OUT?.trim();

  return {
    simDbUrl: rawSimDb,
    simDbName: isolation.dbName,
    simRedisUrl: rawSimRedis,
    simRedisDbIndex: isolation.redisDbIndex,
    devRedisDbIndex,
    testRedisDbIndex,
    e2eRedisDbIndex,
    evidenceOut:
      rawEvidenceOut && rawEvidenceOut.length > 0 ? rawEvidenceOut : undefined,
  };
}

export async function ensureSimInfraAndMigrate(
  simEnv: SimEnvConfig,
): Promise<void> {
  const parsedDb = new URL(simEnv.simDbUrl);
  const adminUrl = new URL(simEnv.simDbUrl);
  adminUrl.pathname = "/postgres";

  const client = new pg.Client({ connectionString: adminUrl.toString() });
  try {
    await client.connect();
  } catch {
    throw new Error(
      `Postgres not reachable at ${parsedDb.host}; run docker compose up -d`,
    );
  }
  try {
    const exists = await client.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [simEnv.simDbName],
    );
    if (exists.rowCount === 0) {
      await client.query(`CREATE DATABASE "${simEnv.simDbName}"`);
    }
  } finally {
    await client.end();
  }

  const redis = new Redis(simEnv.simRedisUrl, {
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
      `Redis not reachable at ${new URL(simEnv.simRedisUrl).host}; run docker compose up -d`,
    );
  } finally {
    redis.disconnect();
  }

  execFileSync(
    "pnpm",
    ["--filter", "@campus-drop/api", "exec", "prisma", "migrate", "deploy"],
    {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: simEnv.simDbUrl },
      stdio: "pipe",
    },
  );
}
