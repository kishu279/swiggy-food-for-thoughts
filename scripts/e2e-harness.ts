import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const requireFromApi = createRequire(
  resolve(process.cwd(), "apps/api/package.json"),
);
const { Redis } = requireFromApi("ioredis") as typeof import("ioredis");
const pg = requireFromApi("pg") as typeof import("pg");

export interface E2eEnvConfig {
  e2eDbUrl: string;
  e2eRedisUrl: string;
  apiPort: number;
  webPort: number;
  apiUrl: string;
  webOrigin: string;
  cookieSecret: string;
  qrSecret: string;
}

function getRedisDbIndex(urlStr: string): number {
  const path = new URL(urlStr).pathname.replace(/^\//, "");
  return path ? Number(path) : 0;
}

export function resolveE2eEnv(): E2eEnvConfig {
  try {
    process.loadEnvFile(resolve(process.cwd(), ".env"));
  } catch {
    // .env optional
  }

  const e2eDbUrl =
    process.env.E2E_DATABASE_URL ||
    "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_e2e?schema=public";
  const dbName = new URL(e2eDbUrl).pathname.replace(/^\//, "");
  if (!dbName.endsWith("_e2e")) {
    throw new Error(
      `Refusing E2E run on database "${dbName}": E2E_DATABASE_URL database name must end with "_e2e".`,
    );
  }

  const devRedisUrl = process.env.REDIS_URL || "redis://localhost:6379";
  const testRedisUrl = process.env.TEST_REDIS_URL || "redis://localhost:6379/1";
  const e2eRedisUrl = process.env.E2E_REDIS_URL || "redis://localhost:6379/2";

  const devDbIdx = getRedisDbIndex(devRedisUrl);
  const testDbIdx = getRedisDbIndex(testRedisUrl);
  const e2eDbIdx = getRedisDbIndex(e2eRedisUrl);

  if (e2eDbIdx === devDbIdx || e2eDbIdx === testDbIdx) {
    throw new Error(
      `Refusing E2E run: E2E_REDIS_URL DB index (${e2eDbIdx}) must differ from dev (${devDbIdx}) and test (${testDbIdx}).`,
    );
  }

  const apiPort = 3101;
  const webPort = 4173;
  return {
    e2eDbUrl,
    e2eRedisUrl,
    apiPort,
    webPort,
    apiUrl: `http://localhost:${apiPort}`,
    webOrigin: `http://localhost:${webPort}`,
    cookieSecret:
      process.env.COOKIE_SECRET && process.env.COOKIE_SECRET.length >= 32
        ? process.env.COOKIE_SECRET
        : "e2e-cookie-secret-at-least-32-characters-long",
    qrSecret:
      process.env.QR_SECRET && process.env.QR_SECRET.length >= 32
        ? process.env.QR_SECRET
        : "e2e-qr-secret-at-least-32-characters-long",
  };
}

export async function ensureE2eInfraReady(envCfg: E2eEnvConfig): Promise<void> {
  const parsedDb = new URL(envCfg.e2eDbUrl);
  const dbName = parsedDb.pathname.replace(/^\//, "");
  const adminUrl = new URL(envCfg.e2eDbUrl);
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
      [dbName],
    );
    if (exists.rowCount === 0) {
      await client.query(`CREATE DATABASE "${dbName}"`);
    }
  } finally {
    await client.end();
  }

  const redis = new Redis(envCfg.e2eRedisUrl, {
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
      `Redis not reachable at ${new URL(envCfg.e2eRedisUrl).host}; run docker compose up -d`,
    );
  } finally {
    redis.disconnect();
  }

  execFileSync(
    "pnpm",
    ["--filter", "@campus-drop/api", "exec", "prisma", "migrate", "deploy"],
    {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: envCfg.e2eDbUrl },
      stdio: "inherit",
    },
  );
}

async function waitForHttp(
  url: string,
  label: string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(
    `${label} did not become ready at ${url} within ${timeoutMs}ms`,
  );
}

export function buildWebForE2e(
  envCfg: E2eEnvConfig,
  opts: { realtime?: "auto" | "ws" | "poll"; demoBanner?: boolean } = {},
): void {
  execFileSync("pnpm", ["--filter", "@campus-drop/web", "build"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: "production",
      VITE_API_URL: envCfg.apiUrl,
      VITE_CAMPUS_TZ: "Asia/Kolkata",
      VITE_REALTIME: opts.realtime ?? "auto",
      VITE_DEMO_BANNER: opts.demoBanner ? "true" : "false",
    },
    stdio: "inherit",
  });
}

async function stopChildGroup(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (!pid || child.exitCode !== null) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // Process may already have exited
  }
  await new Promise<void>((resolveStop) => {
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // Ignore if exited
      }
      resolveStop();
    }, 600);
    child.once("exit", () => {
      clearTimeout(timer);
      resolveStop();
    });
  });
}

export async function startE2eApiServer(envCfg: E2eEnvConfig): Promise<{
  stop: () => Promise<void>;
}> {
  const child: ChildProcess = spawn(
    process.execPath,
    ["--import", "tsx", "apps/api/src/index.ts"],
    {
      cwd: process.cwd(),
      detached: true,
      env: {
        ...process.env,
        PORT: String(envCfg.apiPort),
        NODE_ENV: "development",
        LOG_LEVEL: "warn",
        DATABASE_URL: envCfg.e2eDbUrl,
        REDIS_URL: envCfg.e2eRedisUrl,
        COOKIE_SECRET: envCfg.cookieSecret,
        QR_SECRET: envCfg.qrSecret,
        WEB_ORIGIN: envCfg.webOrigin,
        DEMO_CONTROLS: "true",
        AI_REDIRECT_ENABLED: "false",
        SWIGGY_ADAPTER: "mock",
        RISK_JOB_INTERVAL_MS: "600000",
        QR_GRACE_MINUTES: "15",
        HOLD_MINUTES: "15",
        MAX_HOLD_MINUTES: "30",
      },
      stdio: "inherit",
    },
  );

  await waitForHttp(`${envCfg.apiUrl}/health`, "E2E API");

  return {
    stop: () => stopChildGroup(child),
  };
}

export async function startE2eWebPreview(envCfg: E2eEnvConfig): Promise<{
  stop: () => Promise<void>;
}> {
  const viteBin = resolve(process.cwd(), "node_modules/vite/bin/vite.js");
  const child: ChildProcess = spawn(
    process.execPath,
    [
      viteBin,
      "preview",
      "--port",
      String(envCfg.webPort),
      "--strictPort",
      "--host",
      "127.0.0.1",
    ],
    {
      cwd: resolve(process.cwd(), "apps/web"),
      detached: true,
      env: process.env,
      stdio: "inherit",
    },
  );

  await waitForHttp(envCfg.webOrigin, "E2E Web preview");

  return {
    stop: () => stopChildGroup(child),
  };
}
