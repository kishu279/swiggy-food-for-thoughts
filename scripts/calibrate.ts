import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createLogger } from "../apps/api/src/logger.js";
import { createRedisClient } from "../apps/api/src/redis/client.js";
import {
  DEFAULT_RISK_PARAMS,
  type RiskParams,
} from "../apps/api/src/risk/params.js";
import { SIM_MODEL } from "../apps/api/src/sim/model.js";
import { runBaselineDoorScenario } from "../apps/api/src/sim/scenarios.js";
import { generateWorld, type SimWorld } from "../apps/api/src/sim/world.js";
import { ensureSimInfraAndMigrate, resolveSimEnv } from "./sim-env.js";

const CALIBRATION_SEEDS = [101, 102, 103, 104, 105] as const;
const HELD_OUT_SEEDS = [
  201, 202, 203, 204, 205, 206, 207, 208, 209, 210,
] as const;
const SENSITIVITY_SEEDS = [301, 302, 303, 304, 305] as const;

const GRID_T_WARN = [0.2, 0.3, 0.4, 0.5, 0.6] as const;
const GRID_T_REDIRECT = [0.45, 0.55, 0.65, 0.75, 0.85] as const;
const CAP_FALSE_REDIRECT_SHARE = 0.2;
const CAP_REDIRECT_RATE = 0.15;

interface GridCell {
  tWarn: number;
  tRedirect: number;
}

interface SummaryStats {
  n: number;
  mean: number;
  sd: number;
  se: number;
  ci95Low: number;
  ci95High: number;
  tCi95Low: number;
  tCi95High: number;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function computeStats(values: readonly number[]): SummaryStats {
  const n = values.length;
  if (n === 0) {
    return {
      n: 0,
      mean: 0,
      sd: 0,
      se: 0,
      ci95Low: 0,
      ci95High: 0,
      tCi95Low: 0,
      tCi95High: 0,
    };
  }
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance =
    n > 1 ? values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1) : 0;
  const sd = Math.sqrt(variance);
  const se = sd / Math.sqrt(n);
  const margin = 1.96 * se;
  const tCrit = n === 10 ? 2.262157 : n === 5 ? 2.776445 : 1.96;
  const tMargin = tCrit * se;
  return {
    n,
    mean: round6(mean),
    sd: round6(sd),
    se: round6(se),
    ci95Low: round6(mean - margin),
    ci95High: round6(mean + margin),
    tCi95Low: round6(mean - tMargin),
    tCi95High: round6(mean + tMargin),
  };
}

function buildGrid(): GridCell[] {
  const cells: GridCell[] = [];
  for (const tWarn of GRID_T_WARN) {
    for (const tRedirect of GRID_T_REDIRECT) {
      if (round2(tRedirect - tWarn) >= 0.05) {
        cells.push({ tWarn, tRedirect });
      }
    }
  }
  return cells;
}

function isOnGridEdge(cell: GridCell): boolean {
  return (
    cell.tWarn === GRID_T_WARN[0] ||
    cell.tWarn === GRID_T_WARN[GRID_T_WARN.length - 1] ||
    cell.tRedirect === GRID_T_REDIRECT[0] ||
    cell.tRedirect === GRID_T_REDIRECT[GRID_T_REDIRECT.length - 1]
  );
}

interface CalibrateCli {
  mode: "all" | "calibration" | "sensitivity" | "followup";
  tWarn?: number;
  tRedirect?: number;
}

function parseCli(argv: readonly string[]): CalibrateCli {
  let mode: CalibrateCli["mode"] = "all";
  let tWarn: number | undefined;
  let tRedirect: number | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const nextVal = argv[i + 1];
    if (arg === "--mode" && nextVal !== undefined) {
      if (
        nextVal !== "all" &&
        nextVal !== "calibration" &&
        nextVal !== "sensitivity" &&
        nextVal !== "followup"
      ) {
        throw new Error(`Invalid --mode "${nextVal}"`);
      }
      mode = nextVal;
      i += 1;
    } else if (arg === "--t-warn" && nextVal !== undefined) {
      tWarn = Number(nextVal);
      i += 1;
    } else if (arg === "--t-redirect" && nextVal !== undefined) {
      tRedirect = Number(nextVal);
      i += 1;
    } else {
      throw new Error(`Unknown or incomplete argument "${arg}"`);
    }
  }
  return {
    mode,
    ...(tWarn !== undefined ? { tWarn } : {}),
    ...(tRedirect !== undefined ? { tRedirect } : {}),
  };
}

function withThresholds(
  base: RiskParams,
  tWarn: number,
  tRedirect: number,
): RiskParams {
  return {
    ...base,
    T_WARN: tWarn,
    T_REDIRECT: tRedirect,
  };
}

async function main(): Promise<void> {
  const cli = parseCli(process.argv.slice(2));
  const simEnv = resolveSimEnv();
  await ensureSimInfraAndMigrate(simEnv);

  const [{ createPrismaClient }, { makeSimAppConfig, runDbScenario }] =
    await Promise.all([
      import("../apps/api/src/db/client.js"),
      import("../apps/api/src/sim/engine.js"),
    ]);

  const prisma = createPrismaClient(simEnv.simDbUrl);
  const redis = createRedisClient(simEnv.simRedisUrl);
  const config = makeSimAppConfig(simEnv.simDbUrl, simEnv.simRedisUrl);
  const logger = createLogger("silent");
  const evidenceDir = resolve(
    process.cwd(),
    simEnv.evidenceOut ?? "docs/progress/evidence",
  );
  mkdirSync(evidenceDir, { recursive: true });

  await prisma.$connect();
  await redis.connect();

  let selectedThresholds: GridCell = {
    tWarn: DEFAULT_RISK_PARAMS.T_WARN,
    tRedirect: DEFAULT_RISK_PARAMS.T_REDIRECT,
  };

  try {
    if (cli.mode === "all" || cli.mode === "calibration") {
      const sweepStart = performance.now();
      const grid = buildGrid();
      process.stderr.write(
        `[calibrate] starting grid sweep: ${grid.length} cells x ${CALIBRATION_SEEDS.length} seeds + no-ai baseline\n`,
      );

      const calWorlds = new Map<number, SimWorld>();
      const calNoAiBySeed = new Map<number, number>();
      for (const seed of CALIBRATION_SEEDS) {
        const world = generateWorld({
          seed,
          students: SIM_MODEL.students.value,
          days: SIM_MODEL.days.value,
          model: SIM_MODEL,
        });
        calWorlds.set(seed, world);
        const noAi = await runDbScenario({
          prisma,
          redis,
          config,
          logger,
          world,
          scoring: false,
          model: SIM_MODEL,
        });
        calNoAiBySeed.set(seed, noAi.failedRate);
        process.stderr.write(
          `[calibrate] no-ai seed=${seed} failedRate=${noAi.failedRate}\n`,
        );
      }

      const noAiMean = computeStats([...calNoAiBySeed.values()]).mean;

      interface CellAggregate {
        tWarn: number;
        tRedirect: number;
        feasible: boolean;
        failedRate: SummaryStats;
        redirectRate: SummaryStats;
        falseRedirectShare: SummaryStats;
        noAiFailedRateMean: number;
        onGridEdge: boolean;
      }

      const cellResults: CellAggregate[] = [];
      for (let idx = 0; idx < grid.length; idx++) {
        const cell = grid[idx]!;
        const failedRates: number[] = [];
        const redirectRates: number[] = [];
        const falseShares: number[] = [];
        const params = withThresholds(
          DEFAULT_RISK_PARAMS,
          cell.tWarn,
          cell.tRedirect,
        );

        for (const seed of CALIBRATION_SEEDS) {
          const out = await runDbScenario({
            prisma,
            redis,
            config,
            logger,
            world: calWorlds.get(seed)!,
            scoring: true,
            riskParams: params,
            model: SIM_MODEL,
          });
          failedRates.push(out.failedRate);
          redirectRates.push(out.redirectRate);
          falseShares.push(out.false_redirect_share);
        }

        const failedStats = computeStats(failedRates);
        const redStats = computeStats(redirectRates);
        const falseStats = computeStats(falseShares);
        const feasible =
          falseStats.mean <= CAP_FALSE_REDIRECT_SHARE &&
          redStats.mean <= CAP_REDIRECT_RATE;

        cellResults.push({
          tWarn: cell.tWarn,
          tRedirect: cell.tRedirect,
          feasible,
          failedRate: failedStats,
          redirectRate: redStats,
          falseRedirectShare: falseStats,
          noAiFailedRateMean: noAiMean,
          onGridEdge: isOnGridEdge(cell),
        });

        process.stderr.write(
          `[calibrate] cell ${idx + 1}/${grid.length} (${cell.tWarn}/${cell.tRedirect}) failed=${failedStats.mean} red=${redStats.mean} false=${falseStats.mean} feasible=${feasible}\n`,
        );
      }

      const feasibleCells = cellResults.filter((c) => c.feasible);
      feasibleCells.sort((a, b) => {
        if (a.failedRate.mean !== b.failedRate.mean) {
          return a.failedRate.mean - b.failedRate.mean;
        }
        if (a.redirectRate.mean !== b.redirectRate.mean) {
          return a.redirectRate.mean - b.redirectRate.mean;
        }
        if (a.tRedirect !== b.tRedirect) {
          return b.tRedirect - a.tRedirect;
        }
        return b.tWarn - a.tWarn;
      });

      const chosenCell = feasibleCells[0] ?? null;
      const sweepElapsedSec = round2((performance.now() - sweepStart) / 1000);

      const gridCsvLines = [
        "tWarn,tRedirect,feasible,failedRateMean,failedRateSd,redirectRateMean,falseRedirectShareMean,noAiFailedRateMean,onGridEdge",
        ...cellResults.map((c) =>
          [
            c.tWarn,
            c.tRedirect,
            c.feasible,
            c.failedRate.mean,
            c.failedRate.sd,
            c.redirectRate.mean,
            c.falseRedirectShare.mean,
            c.noAiFailedRateMean,
            c.onGridEdge,
          ].join(","),
        ),
      ];
      writeFileSync(
        resolve(evidenceDir, "P8-calibration-grid.csv"),
        `${gridCsvLines.join("\n")}\n`,
        "utf8",
      );

      // Held-out evaluation: no-F4, current defaults, and chosen cell
      const heldOutStart = performance.now();
      const heldWorlds = new Map<number, SimWorld>();
      for (const seed of HELD_OUT_SEEDS) {
        heldWorlds.set(
          seed,
          generateWorld({
            seed,
            students: SIM_MODEL.students.value,
            days: SIM_MODEL.days.value,
            model: SIM_MODEL,
          }),
        );
      }

      async function evaluateHeldOutSetting(
        label: string,
        scoring: boolean,
        cell: GridCell | null,
      ) {
        const failedRates: number[] = [];
        const redirectRates: number[] = [];
        const falseShares: number[] = [];
        const bValues: number[] = [];
        const perSeed: Array<{
          seed: number;
          failedRate: number;
          redirectRate: number;
          falseRedirectShare: number;
          b: number;
          pickedUp: number;
          failedPickup: number;
        }> = [];
        const params =
          cell !== null
            ? withThresholds(DEFAULT_RISK_PARAMS, cell.tWarn, cell.tRedirect)
            : DEFAULT_RISK_PARAMS;

        for (const seed of HELD_OUT_SEEDS) {
          const out = await runDbScenario({
            prisma,
            redis,
            config,
            logger,
            world: heldWorlds.get(seed)!,
            scoring,
            riskParams: params,
            model: SIM_MODEL,
          });
          failedRates.push(out.failedRate);
          redirectRates.push(out.redirectRate);
          falseShares.push(out.false_redirect_share);
          bValues.push(out.b);
          perSeed.push({
            seed,
            failedRate: out.failedRate,
            redirectRate: out.redirectRate,
            falseRedirectShare: out.false_redirect_share,
            b: out.b,
            pickedUp: out.picked_up,
            failedPickup: out.failed_pickup,
          });
        }

        return {
          label,
          tWarn: cell?.tWarn ?? null,
          tRedirect: cell?.tRedirect ?? null,
          failedRate: computeStats(failedRates),
          redirectRate: computeStats(redirectRates),
          falseRedirectShare: computeStats(falseShares),
          b: computeStats(bValues),
          perSeed,
        };
      }

      const heldNoF4 = await evaluateHeldOutSetting("hub-no-ai", false, null);
      const heldDefaults = await evaluateHeldOutSetting("defaults", true, {
        tWarn: DEFAULT_RISK_PARAMS.T_WARN,
        tRedirect: DEFAULT_RISK_PARAMS.T_REDIRECT,
      });
      const heldChosen =
        chosenCell !== null
          ? await evaluateHeldOutSetting("chosen", true, {
              tWarn: chosenCell.tWarn,
              tRedirect: chosenCell.tRedirect,
            })
          : null;

      function pairedDiffVsNoAi(
        setting: Awaited<ReturnType<typeof evaluateHeldOutSetting>>,
      ) {
        const diffs = setting.perSeed.map((row, i) =>
          round6(row.failedRate - heldNoF4.perSeed[i]!.failedRate),
        );
        return {
          perSeedDelta: setting.perSeed.map((row, i) => ({
            seed: row.seed,
            deltaFailedRate: diffs[i]!,
          })),
          stats: computeStats(diffs),
        };
      }

      const defaultsPaired = pairedDiffVsNoAi(heldDefaults);
      const chosenPaired = heldChosen ? pairedDiffVsNoAi(heldChosen) : null;

      const updateApproved =
        chosenCell !== null &&
        heldChosen !== null &&
        heldChosen.failedRate.mean < heldDefaults.failedRate.mean &&
        heldChosen.falseRedirectShare.mean <= CAP_FALSE_REDIRECT_SHARE &&
        heldChosen.redirectRate.mean <= CAP_REDIRECT_RATE;

      if (updateApproved && chosenCell !== null) {
        selectedThresholds = {
          tWarn: chosenCell.tWarn,
          tRedirect: chosenCell.tRedirect,
        };
      }

      const heldOutElapsedSec = round2(
        (performance.now() - heldOutStart) / 1000,
      );

      const summaryJson = {
        preregistration: {
          calibrationSeeds: [...CALIBRATION_SEEDS],
          heldOutSeeds: [...HELD_OUT_SEEDS],
          gridSize: grid.length,
          caps: {
            falseRedirectShare: CAP_FALSE_REDIRECT_SHARE,
            redirectRate: CAP_REDIRECT_RATE,
          },
          tieBreakOrder: [
            "lower failedRate mean",
            "lower redirectRate mean",
            "higher T_REDIRECT",
            "higher T_WARN",
          ],
        },
        sweepElapsedSec,
        heldOutElapsedSec,
        feasibleCount: feasibleCells.length,
        chosenCell,
        updateApproved,
        activeThresholds: selectedThresholds,
        heldOut: {
          ciMethod: "mean +- 1.96 * sampleSd / sqrt(n)",
          noF4: heldNoF4,
          defaults: {
            ...heldDefaults,
            pairedVsNoF4: defaultsPaired,
          },
          chosen: heldChosen
            ? {
                ...heldChosen,
                pairedVsNoF4: chosenPaired,
              }
            : null,
        },
      };

      writeFileSync(
        resolve(evidenceDir, "P8-calibration.json"),
        `${JSON.stringify(summaryJson, null, 2)}\n`,
        "utf8",
      );
      process.stderr.write(
        `[calibrate] calibration done in ${sweepElapsedSec}s, held-out in ${heldOutElapsedSec}s, chosen=${chosenCell ? `${chosenCell.tWarn}/${chosenCell.tRedirect}` : "none"}, updateApproved=${updateApproved}\n`,
      );
    }

    if (cli.mode === "all" || cli.mode === "sensitivity") {
      if (cli.tWarn !== undefined && cli.tRedirect !== undefined) {
        selectedThresholds = {
          tWarn: cli.tWarn,
          tRedirect: cli.tRedirect,
        };
      }
      const sensStart = performance.now();
      const multipliers = [0.5, 1, 1.5] as const;
      const params = withThresholds(
        DEFAULT_RISK_PARAMS,
        selectedThresholds.tWarn,
        selectedThresholds.tRedirect,
      );

      const lines = [
        "lateTailMult,pFollowMult,tWarn,tRedirect,noAiFailedRateMean,noAiFailedRateSd,f4FailedRateMean,f4FailedRateSd,improvementMean,relativeReductionPct,f4RedirectRateMean,f4FalseRedirectShareMean",
      ];

      for (const lateTailMult of multipliers) {
        const noAiRates: number[] = [];
        for (const seed of SENSITIVITY_SEEDS) {
          const world = generateWorld({
            seed,
            students: SIM_MODEL.students.value,
            days: SIM_MODEL.days.value,
            model: SIM_MODEL,
            behaviorOverrides: {
              lateTailMultiplier: lateTailMult,
              pFollowMultiplier: 1,
            },
          });
          const noAi = await runDbScenario({
            prisma,
            redis,
            config,
            logger,
            world,
            scoring: false,
            model: SIM_MODEL,
          });
          noAiRates.push(noAi.failedRate);
        }
        const noAiStats = computeStats(noAiRates);

        for (const pFollowMult of multipliers) {
          const f4Rates: number[] = [];
          const f4Reds: number[] = [];
          const f4False: number[] = [];

          for (const seed of SENSITIVITY_SEEDS) {
            const world = generateWorld({
              seed,
              students: SIM_MODEL.students.value,
              days: SIM_MODEL.days.value,
              model: SIM_MODEL,
              behaviorOverrides: {
                lateTailMultiplier: lateTailMult,
                pFollowMultiplier: pFollowMult,
              },
            });
            const f4 = await runDbScenario({
              prisma,
              redis,
              config,
              logger,
              world,
              scoring: true,
              riskParams: params,
              model: SIM_MODEL,
            });
            f4Rates.push(f4.failedRate);
            f4Reds.push(f4.redirectRate);
            f4False.push(f4.false_redirect_share);
          }

          const f4Stats = computeStats(f4Rates);
          const redStats = computeStats(f4Reds);
          const falseStats = computeStats(f4False);
          const improvementMean = round6(noAiStats.mean - f4Stats.mean);
          const relativeReductionPct =
            noAiStats.mean > 0
              ? round2((improvementMean / noAiStats.mean) * 100)
              : 0;

          lines.push(
            [
              lateTailMult,
              pFollowMult,
              selectedThresholds.tWarn,
              selectedThresholds.tRedirect,
              noAiStats.mean,
              noAiStats.sd,
              f4Stats.mean,
              f4Stats.sd,
              improvementMean,
              relativeReductionPct,
              redStats.mean,
              falseStats.mean,
            ].join(","),
          );

          process.stderr.write(
            `[sensitivity] lateTail=x${lateTailMult} pFollow=x${pFollowMult} noAi=${noAiStats.mean} f4=${f4Stats.mean} diff=${improvementMean}\n`,
          );
        }
      }

      writeFileSync(
        resolve(evidenceDir, "P8-model-sensitivity.csv"),
        `${lines.join("\n")}\n`,
        "utf8",
      );
      const sensElapsedSec = round2((performance.now() - sensStart) / 1000);
      process.stderr.write(
        `[calibrate] model sensitivity done in ${sensElapsedSec}s\n`,
      );
    }

    if (cli.mode === "followup") {
      const calibrationPath = resolve(evidenceDir, "P8-calibration.json");
      const calRaw = JSON.parse(readFileSync(calibrationPath, "utf8")) as {
        heldOut: {
          noF4: {
            perSeed: Array<{ seed: number; failedRate: number; b: number }>;
            failedRate: SummaryStats;
          };
          defaults: {
            perSeed: Array<{ seed: number; failedRate: number; b: number }>;
            failedRate: SummaryStats;
          };
          chosen: {
            perSeed: Array<{ seed: number; failedRate: number; b: number }>;
            failedRate: SummaryStats;
          };
        };
      };

      const noF4PerSeed = calRaw.heldOut.noF4.perSeed;
      const defaultPerSeed = calRaw.heldOut.defaults.perSeed;
      const chosenPerSeed = calRaw.heldOut.chosen.perSeed;

      // 1. Paired diff: chosen (0.20/0.85) minus defaults (0.35/0.65)
      const chosenMinusDefaultDiffs = chosenPerSeed.map((row, idx) => ({
        seed: row.seed,
        chosenFailedRate: row.failedRate,
        defaultFailedRate: defaultPerSeed[idx]!.failedRate,
        diff: round6(row.failedRate - defaultPerSeed[idx]!.failedRate),
      }));
      const chosenMinusDefaultStats = computeStats(
        chosenMinusDefaultDiffs.map((d) => d.diff),
      );

      // 2. Break-even sweep for DOOR_ACCESS_FAIL_PROB on held-out seeds
      const heldWorlds = HELD_OUT_SEEDS.map((seed) =>
        generateWorld({
          seed,
          students: SIM_MODEL.students.value,
          days: SIM_MODEL.days.value,
          model: SIM_MODEL,
        }),
      );
      const pAccessGrid = [0, 0.02, 0.04, 0.06, 0.08, 0.12] as const;
      const hubNoAiMean = calRaw.heldOut.noF4.failedRate.mean;
      const hubF4DefaultMean = calRaw.heldOut.defaults.failedRate.mean;
      const hubF4ChosenMean = calRaw.heldOut.chosen.failedRate.mean;

      const breakevenRows: Array<{
        pAccess: number;
        doorMean: number;
        doorSd: number;
        hubNoAiMean: number;
        hubF4DefaultMean: number;
        hubF4ChosenMean: number;
      }> = [];

      for (const pAccess of pAccessGrid) {
        const doorRates = heldWorlds.map(
          (w) => runBaselineDoorScenario(w, SIM_MODEL, pAccess).failedRate,
        );
        const st = computeStats(doorRates);
        breakevenRows.push({
          pAccess,
          doorMean: st.mean,
          doorSd: st.sd,
          hubNoAiMean,
          hubF4DefaultMean,
          hubF4ChosenMean,
        });
      }

      const interpolateBreakEven = (target: number) => {
        for (let i = 1; i < breakevenRows.length; i++) {
          const a = breakevenRows[i - 1]!;
          const b = breakevenRows[i]!;
          if (
            (a.doorMean <= target && b.doorMean >= target) ||
            (a.doorMean >= target && b.doorMean <= target)
          ) {
            const span = b.doorMean - a.doorMean;
            const frac = span === 0 ? 0 : (target - a.doorMean) / span;
            return {
              pAccess: round6(a.pAccess + frac * (b.pAccess - a.pAccess)),
              bracket: [a.pAccess, b.pAccess],
            };
          }
        }
        return null;
      };

      const breakevenNoAi = interpolateBreakEven(hubNoAiMean);
      const breakevenF4Default = interpolateBreakEven(hubF4DefaultMean);
      const breakevenF4Chosen = interpolateBreakEven(hubF4ChosenMean);

      const breakevenCsv = [
        "pAccess,doorFailedRateMean,doorFailedRateSd,hubNoAiFailedRateMean,hubF4DefaultFailedRateMean,hubF4ChosenFailedRateMean,diffDoorMinusHubNoAi,diffDoorMinusF4Default,diffDoorMinusF4Chosen",
        ...breakevenRows.map((r) =>
          [
            r.pAccess,
            r.doorMean,
            r.doorSd,
            r.hubNoAiMean,
            r.hubF4DefaultMean,
            r.hubF4ChosenMean,
            round6(r.doorMean - r.hubNoAiMean),
            round6(r.doorMean - r.hubF4DefaultMean),
            round6(r.doorMean - r.hubF4ChosenMean),
          ].join(","),
        ),
      ];
      writeFileSync(
        resolve(evidenceDir, "P8-door-breakeven.csv"),
        `${breakevenCsv.join("\n")}\n`,
        "utf8",
      );

      // 3. Exploratory control scenario (NOT pre-registered): hub-longer-hold (+10 and +15 min, no scoring)
      const controlExtras = [10, 15] as const;
      const controlSummary: Array<{
        variant: string;
        holdExtraMin: number;
        effectiveHoldMinPastSlotEnd: number;
        failedRate: SummaryStats;
        pairedVsNoAi: SummaryStats;
        pairedVsF4Default: SummaryStats;
        pairedVsF4Chosen: SummaryStats;
        perSeed: Array<{
          seed: number;
          failedRate: number;
          minusNoAi: number;
          minusF4Default: number;
          minusF4Chosen: number;
        }>;
      }> = [];

      const holdCsvLines = [
        "variant,holdExtraMin,effectiveHoldAfterSlotEndMin,seed,controlFailedRate,noAiFailedRate,f4DefaultFailedRate,f4ChosenFailedRate,diffVsNoAi,diffVsF4Default,diffVsF4Chosen",
      ];

      for (const extraMin of controlExtras) {
        const rates: number[] = [];
        const vsNoAi: number[] = [];
        const vsDefault: number[] = [];
        const vsChosen: number[] = [];
        const perSeedRows: Array<{
          seed: number;
          failedRate: number;
          minusNoAi: number;
          minusF4Default: number;
          minusF4Chosen: number;
        }> = [];
        const variant = `hub-longer-hold-+${extraMin}`;
        const effHold = Math.min(
          config.MAX_HOLD_MINUTES,
          config.HOLD_MINUTES + extraMin,
        );

        for (let i = 0; i < HELD_OUT_SEEDS.length; i++) {
          const seed = HELD_OUT_SEEDS[i]!;
          const out = await runDbScenario({
            prisma,
            redis,
            config,
            logger,
            world: heldWorlds[i]!,
            scoring: false,
            holdExtraMinutes: extraMin,
            model: SIM_MODEL,
          });
          const noAiRate = noF4PerSeed[i]!.failedRate;
          const defRate = defaultPerSeed[i]!.failedRate;
          const chRate = chosenPerSeed[i]!.failedRate;
          const dNo = round6(out.failedRate - noAiRate);
          const dDef = round6(out.failedRate - defRate);
          const dCh = round6(out.failedRate - chRate);
          rates.push(out.failedRate);
          vsNoAi.push(dNo);
          vsDefault.push(dDef);
          vsChosen.push(dCh);
          perSeedRows.push({
            seed,
            failedRate: out.failedRate,
            minusNoAi: dNo,
            minusF4Default: dDef,
            minusF4Chosen: dCh,
          });
          holdCsvLines.push(
            [
              variant,
              extraMin,
              effHold,
              seed,
              out.failedRate,
              noAiRate,
              defRate,
              chRate,
              dNo,
              dDef,
              dCh,
            ].join(","),
          );
          process.stderr.write(
            `[control] ${variant} seed=${seed} failed=${out.failedRate} vsDef=${dDef} vsChosen=${dCh}\n`,
          );
        }

        controlSummary.push({
          variant,
          holdExtraMin: extraMin,
          effectiveHoldMinPastSlotEnd: effHold,
          failedRate: computeStats(rates),
          pairedVsNoAi: computeStats(vsNoAi),
          pairedVsF4Default: computeStats(vsDefault),
          pairedVsF4Chosen: computeStats(vsChosen),
          perSeed: perSeedRows,
        });
      }

      writeFileSync(
        resolve(evidenceDir, "P8-hold-control.csv"),
        `${holdCsvLines.join("\n")}\n`,
        "utf8",
      );

      const followupJson = {
        chosenMinusDefaultsHeldOut: {
          perSeed: chosenMinusDefaultDiffs,
          stats: chosenMinusDefaultStats,
        },
        doorBreakeven: {
          method:
            "Piecewise linear interpolation across p_access in [0, 0.02, 0.04, 0.06, 0.08, 0.12] on held-out seeds 201..210",
          rows: breakevenRows,
          breakevenVsHubNoAi: breakevenNoAi,
          breakevenVsF4Default: breakevenF4Default,
          breakevenVsF4Chosen: breakevenF4Chosen,
        },
        exploratoryHoldControl: {
          status: "EXPLORATORY (NOT PRE-REGISTERED)",
          controls: controlSummary,
        },
      };
      writeFileSync(
        resolve(evidenceDir, "P8-followup-analysis.json"),
        `${JSON.stringify(followupJson, null, 2)}\n`,
        "utf8",
      );
      process.stderr.write(
        `[followup] done: breakeven(no-ai)=${breakevenNoAi?.pAccess} breakeven(f4-def)=${breakevenF4Default?.pAccess} chosen-def=${chosenMinusDefaultStats.mean}\n`,
      );
    }
  } finally {
    await redis.quit();
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
