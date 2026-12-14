import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";

function loadOptionalDotEnv(): void {
  try {
    process.loadEnvFile(resolve(process.cwd(), ".env"));
  } catch {
    // .env is optional when shell env supplies variables directly
  }
}

function parseFlags(argv: string[]): {
  smoke: boolean;
  skipBuild: boolean;
  seed: boolean;
  port: number;
} {
  let smoke = false;
  let skipBuild = false;
  let seed = false;
  let port = Number(process.env.VERCEL_LOCAL_PORT || "3080");

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--smoke") smoke = true;
    else if (arg === "--skip-build") skipBuild = true;
    else if (arg === "--seed") seed = true;
    else if (arg === "--port" && argv[i + 1]) {
      port = Number(argv[i + 1]);
      i += 1;
    }
  }
  return { smoke, skipBuild, seed, port };
}

async function waitForHealth(
  baseUrl: string,
  child: ChildProcess,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `vercel-local-host exited early with code ${child.exitCode}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        return (await res.json()) as Record<string, unknown>;
      }
    } catch {
      // retry until timeout
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

function resolveRuntimeEnv(port: number): NodeJS.ProcessEnv {
  const nodeEnv = process.env.NODE_ENV || "development";
  const cookieSecret =
    process.env.COOKIE_SECRET && process.env.COOKIE_SECRET.length >= 32
      ? process.env.COOKIE_SECRET
      : "local-vercel-cookie-secret-at-least-32-chars";
  const qrSecret =
    process.env.QR_SECRET && process.env.QR_SECRET.length >= 32
      ? process.env.QR_SECRET
      : "local-vercel-qr-secret-at-least-32-chars-ok";
  const internalToken =
    process.env.INTERNAL_TOKEN && process.env.INTERNAL_TOKEN.length >= 32
      ? process.env.INTERNAL_TOKEN
      : "local-vercel-internal-token-32-chars-min";
  const staffCode =
    process.env.DEMO_STAFF_CODE && process.env.DEMO_STAFF_CODE.length >= 8
      ? process.env.DEMO_STAFF_CODE
      : "local-staff-code";

  return {
    ...process.env,
    NODE_ENV: nodeEnv,
    PORT: String(port),
    HOST: "127.0.0.1",
    DEPLOY_TARGET: "vercel",
    API_BASE_PATH: "/api",
    RISK_TICK_MODE: process.env.RISK_TICK_MODE || "lazy",
    DEMO_CONTROLS: process.env.DEMO_CONTROLS || "true",
    DEMO_RESET_ENABLED: process.env.DEMO_RESET_ENABLED || "false",
    COOKIE_SECRET: cookieSecret,
    QR_SECRET: qrSecret,
    INTERNAL_TOKEN: internalToken,
    DEMO_STAFF_CODE: staffCode,
    LOG_LEVEL: process.env.LOG_LEVEL || "warn",
  };
}

async function main(): Promise<void> {
  loadOptionalDotEnv();
  const flags = parseFlags(process.argv.slice(2));
  const root = process.cwd();
  const runtimeEnv = resolveRuntimeEnv(flags.port);

  if (!flags.skipBuild) {
    execFileSync("pnpm", ["db:generate"], { stdio: "inherit", cwd: root });
    execFileSync("node", ["scripts/build-vercel-api.mjs"], {
      stdio: "inherit",
      cwd: root,
    });
    execFileSync("pnpm", ["--filter", "@campus-drop/web", "build"], {
      stdio: "inherit",
      cwd: root,
      env: {
        ...process.env,
        VITE_API_URL: "/api",
        VITE_SOCKET_PATH: "/api/socket.io",
        VITE_REALTIME: process.env.VITE_REALTIME || "auto",
        VITE_DEMO_BANNER: process.env.VITE_DEMO_BANNER || "true",
      },
    });
  }

  if (flags.seed) {
    execFileSync("tsx", ["scripts/seed-demo.ts"], {
      stdio: "inherit",
      cwd: root,
      env: runtimeEnv,
    });
  }

  const baseUrl = `http://127.0.0.1:${flags.port}`;
  const child = spawn(process.execPath, ["scripts/vercel-local-host.mjs"], {
    cwd: root,
    env: runtimeEnv,
    stdio: ["ignore", "inherit", "inherit"],
  });

  const stopChild = () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
    }
  };
  process.once("SIGINT", () => {
    stopChild();
    process.exit(0);
  });
  process.once("SIGTERM", () => {
    stopChild();
    process.exit(0);
  });

  try {
    const health = await waitForHealth(baseUrl, child);
    console.log(
      `VERCEL_LOCAL_READY url=${baseUrl} deployTarget=${String(health.deployTarget)} riskTickMode=${String(health.riskTickMode)}`,
    );

    if (flags.smoke) {
      const maintRes = await fetch(`${baseUrl}/api/internal/maintenance`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${String(runtimeEnv.INTERNAL_TOKEN)}`,
        },
      });
      if (!maintRes.ok) {
        throw new Error(
          `Pre-smoke /api/internal/maintenance returned HTTP ${maintRes.status}`,
        );
      }
      execFileSync("tsx", ["scripts/smoke-remote.ts"], {
        stdio: "inherit",
        cwd: root,
        env: {
          ...process.env,
          SMOKE_BASE_URL: baseUrl,
          SMOKE_STAFF_CODE: String(runtimeEnv.DEMO_STAFF_CODE),
          SMOKE_CONFIRM: "yes",
        },
      });
      stopChild();
      return;
    }

    await new Promise<void>((resolveExit) => {
      child.once("exit", () => resolveExit());
    });
  } finally {
    if (flags.smoke) {
      stopChild();
    }
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
