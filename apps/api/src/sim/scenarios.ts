import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import type { CampusRedis } from "../redis/client.js";
import type { RiskParams } from "../risk/params.js";
import { runDbScenario, type DbScenarioMetrics } from "./engine.js";
import { SIM_MODEL, type SimModelSpec } from "./model.js";
import { skewWorldForPeakCongestion, type SimWorld } from "./world.js";

export type ScenarioName =
  "baseline-door" | "hub-no-ai" | "hub-with-f4" | "peak-congestion";

export const ALL_SCENARIOS: readonly ScenarioName[] = [
  "baseline-door",
  "hub-no-ai",
  "hub-with-f4",
  "peak-congestion",
];

export interface DoorBaselineMetrics {
  kind: "MODEL";
  note: string;
  orders_attempted: number;
  lost_orders: number;
  created: number;
  picked_up: number;
  failed_pickup: number;
  cancelled: number;
  failedRate: number;
  redirects: number;
  redirect_saved: number;
  extend_hold_saves: number;
  false_redirects: number;
  false_redirect_share: number;
  redirectRate: number;
  drops: number;
  redirect_extra_drops: number;
  b: number;
  avgRiderWaitSeconds: number;
  door_equivalent_stops: number;
  rider_minutes: number;
  perDayFailedRate: number[];
}

export type ScenarioMetrics = DoorBaselineMetrics | DbScenarioMetrics;

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function runBaselineDoorScenario(
  world: SimWorld,
  model: SimModelSpec = SIM_MODEL,
  doorAccessFailProb: number = model.doorAccessFailProb.value,
): DoorBaselineMetrics {
  const { d } = model.doorBaseline.value;
  let pickedUp = 0;
  let failedPickup = 0;

  const dayPicked = Array.from({ length: world.days }, () => 0);
  const dayFailed = Array.from({ length: world.days }, () => 0);

  for (const ord of world.orders) {
    // Student lateness is NOT a door failure (the rider can call); order fails on access failure OR no-show.
    if (ord.doorFailDraw < doorAccessFailProb || ord.noShow) {
      failedPickup += 1;
      dayFailed[ord.day] = (dayFailed[ord.day] ?? 0) + 1;
    } else {
      pickedUp += 1;
      dayPicked[ord.day] = (dayPicked[ord.day] ?? 0) + 1;
    }
  }

  const created = world.orders.length;
  const perDayFailedRate = dayPicked.map((p, day) => {
    const f = dayFailed[day] ?? 0;
    const denom = p + f;
    return denom > 0 ? round6(f / denom) : 0;
  });

  return {
    kind: "MODEL",
    note: `Parametric door baseline (doorAccessFailProb=${doorAccessFailProb} OR latent noShow; student lateness excluded; d=${d} from docs/05)`,
    orders_attempted: created,
    lost_orders: 0,
    created,
    picked_up: pickedUp,
    failed_pickup: failedPickup,
    cancelled: 0,
    failedRate: created > 0 ? round6(failedPickup / created) : 0,
    redirects: 0,
    redirect_saved: 0,
    extend_hold_saves: 0,
    false_redirects: 0,
    false_redirect_share: 0,
    redirectRate: 0,
    drops: created,
    redirect_extra_drops: 0,
    b: created > 0 ? round6(pickedUp / created) : 0,
    avgRiderWaitSeconds: 0,
    door_equivalent_stops: created,
    rider_minutes: created * d,
    perDayFailedRate,
  };
}

export async function runScenarios(input: {
  prisma: PrismaClient;
  redis: CampusRedis;
  config: AppConfig;
  logger: Logger;
  world: SimWorld;
  scenarios: readonly ScenarioName[];
  riskParams?: RiskParams;
  model?: SimModelSpec;
}): Promise<{
  worldHash: string;
  results: Partial<Record<ScenarioName, ScenarioMetrics>>;
}> {
  const model = input.model ?? SIM_MODEL;
  const results: Partial<Record<ScenarioName, ScenarioMetrics>> = {};

  for (const scenario of input.scenarios) {
    if (scenario === "baseline-door") {
      results[scenario] = runBaselineDoorScenario(input.world, model);
      continue;
    }
    if (scenario === "hub-no-ai") {
      results[scenario] = await runDbScenario({
        prisma: input.prisma,
        redis: input.redis,
        config: input.config,
        logger: input.logger,
        world: input.world,
        scoring: false,
        model,
        ...(input.riskParams ? { riskParams: input.riskParams } : {}),
      });
      continue;
    }
    if (scenario === "hub-with-f4") {
      results[scenario] = await runDbScenario({
        prisma: input.prisma,
        redis: input.redis,
        config: input.config,
        logger: input.logger,
        world: input.world,
        scoring: true,
        model,
        ...(input.riskParams ? { riskParams: input.riskParams } : {}),
      });
      continue;
    }
    if (scenario === "peak-congestion") {
      const skewedWorld = skewWorldForPeakCongestion(input.world, model);
      results[scenario] = await runDbScenario({
        prisma: input.prisma,
        redis: input.redis,
        config: input.config,
        logger: input.logger,
        world: skewedWorld,
        scoring: true,
        model,
        ...(input.riskParams ? { riskParams: input.riskParams } : {}),
      });
    }
  }

  return {
    worldHash: input.world.worldHash,
    results,
  };
}
