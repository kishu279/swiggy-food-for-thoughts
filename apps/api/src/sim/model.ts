import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export type EvidenceTag = "ASSUMPTION" | "MEASURED" | "BENCHMARK" | "SIMULATED";

export interface TaggedParam<T> {
  readonly value: T;
  readonly tag: EvidenceTag;
  readonly source: string;
  readonly n?: number;
}

export interface SimHubSpec {
  readonly id: string;
  readonly name: string;
  readonly lat: number;
  readonly lng: number;
  readonly capacityPerSlot: number;
}

export interface ArrivalMixSpec {
  readonly onTimeShare: number;
  readonly onTimeMin: number;
  readonly onTimeMax: number;
  readonly lateShare: number;
  readonly lateMin: number;
  readonly lateMax: number;
  readonly veryLateShare: number;
  readonly veryLateMin: number;
  readonly veryLateMax: number;
}

export interface DoorBaselineInputs {
  readonly d: number;
}

export interface SimModelSpec {
  readonly students: TaggedParam<number>;
  readonly days: TaggedParam<number>;
  readonly slotLengthMin: TaggedParam<number>;
  readonly orderProbPerDay: TaggedParam<number>;
  readonly orderLeadMin: TaggedParam<number>;
  readonly lunchPeakMin: TaggedParam<number>;
  readonly lunchSdMin: TaggedParam<number>;
  readonly lunchShare: TaggedParam<number>;
  readonly dinnerPeakMin: TaggedParam<number>;
  readonly dinnerSdMin: TaggedParam<number>;
  readonly dinnerShare: TaggedParam<number>;
  readonly nearestHubProb: TaggedParam<number>;
  readonly slotRetryCount: TaggedParam<number>;
  readonly reliableShare: TaggedParam<number>;
  readonly reliableNoShowProb: TaggedParam<number>;
  readonly unreliableNoShowProb: TaggedParam<number>;
  readonly arrivalMix: TaggedParam<ArrivalMixSpec>;
  readonly assignLeadMin: TaggedParam<number>;
  readonly readyDelayMin: TaggedParam<number>;
  readonly walkMetersPerMin: TaggedParam<number>;
  readonly pFollowRedirect: TaggedParam<number>;
  readonly optInShare: TaggedParam<number>;
  readonly peakSkewShare: TaggedParam<number>;
  readonly doorAccessFailProb: TaggedParam<number>;
  readonly hubs: readonly TaggedParam<SimHubSpec>[];
  readonly doorBaseline: TaggedParam<DoorBaselineInputs>;
}

const DEFAULT_DOCS_05_PATH = resolve(
  import.meta.dirname,
  "../../../../docs/05-impact-model.md",
);
const DEFAULT_EVIDENCE_PATH = resolve(
  import.meta.dirname,
  "../../../../docs/evidence.md",
);

export const DEFAULT_DOOR_ACCESS_FAIL_PROB = 0.04;

export function solveDoorAccessFromMeasuredF0(
  measuredF0: number,
  noShowFloor: number,
): number {
  const denom = 1 - noShowFloor;
  if (denom <= 0) {
    throw new Error("Cannot solve p_access when noShowFloor >= 1");
  }
  const raw = 1 - (1 - measuredF0) / denom;
  return Math.max(0, Math.min(1, raw));
}

export function readMeasuredDoorF0FromEvidence(
  evidencePath: string = DEFAULT_EVIDENCE_PATH,
): { value: number; source: string; n: number } | null {
  if (!existsSync(evidencePath)) {
    return null;
  }
  const markdown = readFileSync(evidencePath, "utf8");
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("|")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 5) continue;
    const inputName = (cells[0] ?? "").toLowerCase();
    const valStr = cells[1] ?? "";
    const tag = (cells[2] ?? "").toUpperCase();
    const source = cells[3] ?? "";
    const nStr = cells[4] ?? "";
    if (
      (inputName.includes("f0") || inputName.includes("handoff problem")) &&
      tag === "MEASURED" &&
      valStr !== ""
    ) {
      const val = Number(valStr.replace(/,/g, ""));
      const n = Number(nStr);
      if (
        Number.isFinite(val) &&
        val >= 0 &&
        val <= 1 &&
        source.length > 0 &&
        Number.isInteger(n) &&
        n > 0
      ) {
        return { value: val, source, n };
      }
    }
  }
  return null;
}

export function readDoorBaselineFromDocs05(
  docsPath: string = DEFAULT_DOCS_05_PATH,
): DoorBaselineInputs {
  const markdown = readFileSync(docsPath, "utf8");
  const jsonMatch = markdown.match(/```json\s*([\s\S]*?)```/);
  if (!jsonMatch?.[1]) {
    throw new Error(`Could not find fenced JSON block in ${docsPath}`);
  }
  const parsed = JSON.parse(jsonMatch[1]) as {
    d?: unknown;
  };
  if (typeof parsed.d !== "number" || !Number.isFinite(parsed.d)) {
    throw new Error(`Invalid d in ${docsPath} JSON block`);
  }
  return { d: parsed.d };
}

function createSimModel(): SimModelSpec {
  const door = readDoorBaselineFromDocs05();
  const reliableShare = 0.8;
  const reliableNoShowProb = 0.02;
  const unreliableNoShowProb = 0.25;
  const noShowFloor =
    reliableShare * reliableNoShowProb +
    (1 - reliableShare) * unreliableNoShowProb;

  const measuredDoorF0 = readMeasuredDoorF0FromEvidence();
  const doorAccessParam: TaggedParam<number> = measuredDoorF0
    ? {
        value: solveDoorAccessFromMeasuredF0(measuredDoorF0.value, noShowFloor),
        tag: "MEASURED",
        source: `Solved p_access = 1 - (1 - f0)/(1 - ${noShowFloor.toFixed(4)}) from docs/evidence.md (${measuredDoorF0.source})`,
        n: measuredDoorF0.n,
      }
    : {
        value: DEFAULT_DOOR_ACCESS_FAIL_PROB,
        tag: "ASSUMPTION",
        source:
          "share of door deliveries that fail because the rider cannot find or enter; to be MEASURED from the interviews and survey. Chosen before seeing any result and is arbitrary; the break-even sweep is the real finding. Student lateness is NOT a door failure (rider can call the student).",
      };

  const spec: SimModelSpec = {
    students: {
      value: 400,
      tag: "ASSUMPTION",
      source:
        "Synthetic 3-day cohort size balancing statistical volume and <=60s local simulation runtime",
    },
    days: {
      value: 3,
      tag: "ASSUMPTION",
      source:
        "3-day simulation horizon accumulating prior-order history across days",
    },
    slotLengthMin: {
      value: 20,
      tag: "ASSUMPTION",
      source: "Fixed 20-minute campus hub slot duration",
    },
    orderProbPerDay: {
      value: 0.35,
      tag: "ASSUMPTION",
      source: "Expected daily probability a campus student places a meal order",
    },
    orderLeadMin: {
      value: 30,
      tag: "ASSUMPTION",
      source: "Minimum minutes before slot start that an order is placed",
    },
    lunchPeakMin: {
      value: 13 * 60,
      tag: "ASSUMPTION",
      source: "Mean lunch delivery target time (13:00)",
    },
    lunchSdMin: {
      value: 40,
      tag: "ASSUMPTION",
      source: "Standard deviation around lunch peak (40 min)",
    },
    lunchShare: {
      value: 0.55,
      tag: "ASSUMPTION",
      source: "Share of daily orders occurring around lunch",
    },
    dinnerPeakMin: {
      value: 20 * 60,
      tag: "ASSUMPTION",
      source: "Mean dinner delivery target time (20:00)",
    },
    dinnerSdMin: {
      value: 50,
      tag: "ASSUMPTION",
      source: "Standard deviation around dinner peak (50 min)",
    },
    dinnerShare: {
      value: 0.45,
      tag: "ASSUMPTION",
      source: "Share of daily orders occurring around dinner",
    },
    nearestHubProb: {
      value: 0.7,
      tag: "ASSUMPTION",
      source:
        "Probability student selects nearest hub; otherwise uniform over other hubs",
    },
    slotRetryCount: {
      value: 2,
      tag: "ASSUMPTION",
      source:
        "Maximum next-slot retries at same hub before an order counts as lost",
    },
    reliableShare: {
      value: reliableShare,
      tag: "ASSUMPTION",
      source: "Share of reliable students in campus population",
    },
    reliableNoShowProb: {
      value: reliableNoShowProb,
      tag: "ASSUMPTION",
      source: "Latent no-show probability for reliable students",
    },
    unreliableNoShowProb: {
      value: unreliableNoShowProb,
      tag: "ASSUMPTION",
      source: "Latent no-show probability for unreliable students",
    },
    arrivalMix: {
      value: {
        onTimeShare: 0.7,
        onTimeMin: 0,
        onTimeMax: 5,
        lateShare: 0.25,
        lateMin: 5,
        lateMax: 30,
        veryLateShare: 0.05,
        veryLateMin: 30,
        veryLateMax: 60,
      },
      tag: "ASSUMPTION",
      source:
        "Latent pickup arrival delay distribution past slot.startsAt + READY_DELAY",
    },
    assignLeadMin: {
      value: 10,
      tag: "ASSUMPTION",
      source: "Minutes before slot start when CONFIRMED batch is dispatched",
    },
    readyDelayMin: {
      value: 2,
      tag: "ASSUMPTION",
      source: "Minutes after rider arrival before hub marks orders READY",
    },
    walkMetersPerMin: {
      value: 80,
      tag: "ASSUMPTION",
      source: "Student walking speed (~4.8 km/h) between campus hubs",
    },
    pFollowRedirect: {
      value: 0.7,
      tag: "ASSUMPTION",
      source:
        "Probability a non-no-show student follows a redirect to another hub",
    },
    optInShare: {
      value: 0.5,
      tag: "ASSUMPTION",
      source: "Group reminder opt-in share aligned with docs/05 example g=0.50",
    },
    peakSkewShare: {
      value: 0.6,
      tag: "ASSUMPTION",
      source:
        "Share of daily orders skewed into 3 lunch peak slots in peak-congestion",
    },
    doorAccessFailProb: doorAccessParam,
    hubs: [
      {
        value: {
          id: "hub-gate",
          name: "Main Gate Hub",
          lat: 12.9716,
          lng: 77.5946,
          capacityPerSlot: 20,
        },
        tag: "ASSUMPTION",
        source: "Copied from apps/api/prisma/seed.ts synthetic demo hub",
      },
      {
        value: {
          id: "hub-hostel",
          name: "Hostel Block A Lobby",
          lat: 12.9731,
          lng: 77.5962,
          capacityPerSlot: 15,
        },
        tag: "ASSUMPTION",
        source: "Copied from apps/api/prisma/seed.ts synthetic demo hub",
      },
      {
        value: {
          id: "hub-library",
          name: "Central Library Porch",
          lat: 12.9744,
          lng: 77.5938,
          capacityPerSlot: 15,
        },
        tag: "ASSUMPTION",
        source: "Copied from apps/api/prisma/seed.ts synthetic demo hub",
      },
    ],
    doorBaseline: {
      value: door,
      tag: "ASSUMPTION",
      source:
        "Door rider minutes d from docs/05-impact-model.md §5 (f0 is simulated output: accessDraw < DOOR_ACCESS_FAIL_PROB OR noShow; student lateness is not a door failure)",
    },
  };
  return Object.freeze(spec);
}

export const SIM_MODEL: SimModelSpec = createSimModel();

export interface BehaviorOverrides {
  lateTailMultiplier?: number;
  pFollowMultiplier?: number;
}

export function resolveArrivalMix(
  base: ArrivalMixSpec,
  lateTailMultiplier = 1,
): ArrivalMixSpec {
  if (lateTailMultiplier === 1) {
    return base;
  }
  const tailScale = lateTailMultiplier;
  const lateShare = Math.min(1, base.lateShare * tailScale);
  const veryLateShare = Math.min(1 - lateShare, base.veryLateShare * tailScale);
  const onTimeShare = Math.max(0, 1 - lateShare - veryLateShare);
  return {
    ...base,
    onTimeShare,
    lateShare,
    veryLateShare,
  };
}
