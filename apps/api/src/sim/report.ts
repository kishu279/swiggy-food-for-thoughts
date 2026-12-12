import { createHash } from "node:crypto";
import type { RiskParams } from "../risk/params.js";
import type { SimModelSpec } from "./model.js";
import type { ScenarioMetrics, ScenarioName } from "./scenarios.js";

export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortKeysDeep(item));
  }
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      const child = obj[key];
      if (child !== undefined) {
        sorted[key] = sortKeysDeep(child);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
}

export interface SimCliEffectArgs {
  seed: number;
  scenario: "all" | ScenarioName;
  students: number;
  days: number;
}

export function computeConfigHash(input: {
  model: SimModelSpec;
  cliArgs: SimCliEffectArgs;
  riskParams: RiskParams;
}): string {
  const payload = canonicalJson({
    model: input.model,
    cliArgs: input.cliArgs,
    riskParams: input.riskParams,
  });
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export interface SimReport {
  schemaVersion: 1;
  configHash: string;
  worldHash: string;
  cli: SimCliEffectArgs;
  riskParams: RiskParams;
  model: SimModelSpec;
  scenarios: Partial<Record<ScenarioName, ScenarioMetrics>>;
}

export function buildSimReportJson(input: {
  model: SimModelSpec;
  cliArgs: SimCliEffectArgs;
  riskParams: RiskParams;
  worldHash: string;
  scenarios: Partial<Record<ScenarioName, ScenarioMetrics>>;
}): string {
  const configHash = computeConfigHash({
    model: input.model,
    cliArgs: input.cliArgs,
    riskParams: input.riskParams,
  });

  const report: SimReport = {
    schemaVersion: 1,
    configHash,
    worldHash: input.worldHash,
    cli: input.cliArgs,
    riskParams: input.riskParams,
    model: input.model,
    scenarios: input.scenarios,
  };

  return canonicalJson(report);
}
