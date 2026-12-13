import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createLogger } from "../apps/api/src/logger.js";
import { createRedisClient } from "../apps/api/src/redis/client.js";
import { DEFAULT_RISK_PARAMS } from "../apps/api/src/risk/params.js";
import { SIM_MODEL } from "../apps/api/src/sim/model.js";
import { buildSimReportJson } from "../apps/api/src/sim/report.js";
import type { ScenarioName } from "../apps/api/src/sim/scenarios.js";
import { generateWorld } from "../apps/api/src/sim/world.js";
import { ensureSimInfraAndMigrate, resolveSimEnv } from "./sim-env.js";

const VALID_SCENARIOS: readonly ScenarioName[] = [
  "baseline-door",
  "hub-no-ai",
  "hub-with-f4",
  "peak-congestion",
];

interface ParsedCliArgs {
  seed: number;
  scenario: "all" | ScenarioName;
  students: number;
  days: number;
  outPath?: string;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let seed: number | undefined;
  let scenario: "all" | ScenarioName = "all";
  let students = SIM_MODEL.students.value;
  let days = SIM_MODEL.days.value;
  let outPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const nextVal = argv[i + 1];
    if (arg === "--seed" && nextVal !== undefined) {
      seed = Number(nextVal);
      i += 1;
    } else if (arg.startsWith("--seed=")) {
      seed = Number(arg.slice("--seed=".length));
    } else if (arg === "--scenario" && nextVal !== undefined) {
      if (
        nextVal !== "all" &&
        !VALID_SCENARIOS.includes(nextVal as ScenarioName)
      ) {
        throw new Error(`Invalid --scenario "${nextVal}"`);
      }
      scenario = nextVal as "all" | ScenarioName;
      i += 1;
    } else if (arg.startsWith("--scenario=")) {
      const val = arg.slice("--scenario=".length);
      if (val !== "all" && !VALID_SCENARIOS.includes(val as ScenarioName)) {
        throw new Error(`Invalid --scenario "${val}"`);
      }
      scenario = val as "all" | ScenarioName;
    } else if (arg === "--students" && nextVal !== undefined) {
      students = Number(nextVal);
      i += 1;
    } else if (arg.startsWith("--students=")) {
      students = Number(arg.slice("--students=".length));
    } else if (arg === "--days" && nextVal !== undefined) {
      days = Number(nextVal);
      i += 1;
    } else if (arg.startsWith("--days=")) {
      days = Number(arg.slice("--days=".length));
    } else if (arg === "--out" && nextVal !== undefined) {
      outPath = nextVal;
      i += 1;
    } else if (arg.startsWith("--out=")) {
      outPath = arg.slice("--out=".length);
    } else {
      throw new Error(`Unknown or incomplete argument "${arg}"`);
    }
  }

  if (seed === undefined || !Number.isInteger(seed)) {
    throw new Error("--seed <integer> is required");
  }
  if (!Number.isInteger(students) || students <= 0) {
    throw new Error("--students must be a positive integer");
  }
  if (!Number.isInteger(days) || days <= 0) {
    throw new Error("--days must be a positive integer");
  }

  return {
    seed,
    scenario,
    students,
    days,
    ...(outPath !== undefined ? { outPath } : {}),
  };
}

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  const simEnv = resolveSimEnv();
  await ensureSimInfraAndMigrate(simEnv);

  const startTime = performance.now();
  process.stderr.write(
    `[sim] db=${simEnv.simDbName} redisIndexes={dev:${simEnv.devRedisDbIndex},test:${simEnv.testRedisDbIndex},e2e:${simEnv.e2eRedisDbIndex},sim:${simEnv.simRedisDbIndex}} seed=${cli.seed} scenario=${cli.scenario} students=${cli.students} days=${cli.days}\n`,
  );

  const [
    { createPrismaClient },
    { makeSimAppConfig },
    { runScenarios, ALL_SCENARIOS },
  ] = await Promise.all([
    import("../apps/api/src/db/client.js"),
    import("../apps/api/src/sim/engine.js"),
    import("../apps/api/src/sim/scenarios.js"),
  ]);

  const prisma = createPrismaClient(simEnv.simDbUrl);
  const redis = createRedisClient(simEnv.simRedisUrl);
  const config = makeSimAppConfig(simEnv.simDbUrl, simEnv.simRedisUrl);
  const logger = createLogger("silent");

  await prisma.$connect();
  await redis.connect();
  try {
    const world = generateWorld({
      seed: cli.seed,
      students: cli.students,
      days: cli.days,
      model: SIM_MODEL,
    });
    const scenarioList: readonly ScenarioName[] =
      cli.scenario === "all" ? ALL_SCENARIOS : [cli.scenario];
    const runOutput = await runScenarios({
      prisma,
      redis,
      config,
      logger,
      world,
      scenarios: scenarioList,
      riskParams: DEFAULT_RISK_PARAMS,
      model: SIM_MODEL,
    });

    const json = buildSimReportJson({
      model: SIM_MODEL,
      cliArgs: {
        seed: cli.seed,
        scenario: cli.scenario,
        students: cli.students,
        days: cli.days,
      },
      riskParams: DEFAULT_RISK_PARAMS,
      worldHash: runOutput.worldHash,
      scenarios: runOutput.results,
    });

    if (cli.outPath) {
      const target = resolve(process.cwd(), cli.outPath);
      mkdirSync(resolve(target, ".."), { recursive: true });
      writeFileSync(target, json, "utf8");
    } else {
      process.stdout.write(json);
    }

    if (simEnv.evidenceOut) {
      const evDir = resolve(process.cwd(), simEnv.evidenceOut);
      mkdirSync(evDir, { recursive: true });
      writeFileSync(
        resolve(evDir, `P8-sim-seed${cli.seed}.json`),
        json,
        "utf8",
      );
    }

    const elapsedSec = ((performance.now() - startTime) / 1000).toFixed(2);
    process.stderr.write(`[sim] completed in ${elapsedSec}s\n`);
  } finally {
    await redis.quit();
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
