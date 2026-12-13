import { createHash } from "node:crypto";
import { haversineKm } from "../risk/redirect.js";
import { createRngStream } from "../rng.js";
import {
  resolveArrivalMix,
  SIM_MODEL,
  type BehaviorOverrides,
  type SimHubSpec,
  type SimModelSpec,
} from "./model.js";

export interface SimSlot {
  id: string;
  day: number;
  indexInDay: number;
  hubId: string;
  startMin: number;
  endMin: number;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
}

export interface SimStudent {
  id: string;
  reliable: boolean;
  noShowProb: number;
  lat: number;
  lng: number;
  nearestHubId: string;
  otherHubIds: string[];
}

export interface SimOrder {
  index: number;
  day: number;
  studentId: string;
  hubId: string;
  slotIndexInDay: number;
  placedAtMin: number;
  optedIn: boolean;
  noShow: boolean;
  delayMinutes: number;
  followDraw: number;
  doorFailDraw: number;
}

export interface SimWorld {
  seed: number;
  baseEpochMs: number;
  studentsCount: number;
  days: number;
  lateTailMultiplier: number;
  pFollowMultiplier: number;
  hubs: SimHubSpec[];
  slots: SimSlot[];
  students: SimStudent[];
  orders: SimOrder[];
  worldHash: string;
}

// Fixed epoch base in UTC so timestamps across identical seeds never depend on wall time
export const SIM_BASE_EPOCH_MS = Date.UTC(2026, 11, 1, 0, 0, 0, 0);

const MINUTES_PER_DAY = 1440;

interface SlotWindowTemplate {
  indexInDay: number;
  startMinOfDay: number;
  endMinOfDay: number;
  meal: "lunch" | "dinner";
}

function buildDailySlotTemplates(slotLengthMin: number): SlotWindowTemplate[] {
  const templates: SlotWindowTemplate[] = [];
  let idx = 0;

  // Lunch block: 11:00 (660) .. 15:00 (900)
  for (let start = 11 * 60; start < 15 * 60; start += slotLengthMin) {
    templates.push({
      indexInDay: idx++,
      startMinOfDay: start,
      endMinOfDay: start + slotLengthMin,
      meal: "lunch",
    });
  }

  // Dinner block: 17:20 (1040) .. 22:40 (1360)
  for (let start = 17 * 60 + 20; start < 22 * 60 + 40; start += slotLengthMin) {
    templates.push({
      indexInDay: idx++,
      startMinOfDay: start,
      endMinOfDay: start + slotLengthMin,
      meal: "dinner",
    });
  }

  return templates;
}

function canonicalHash(value: unknown): string {
  const serialized = JSON.stringify(value);
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

export interface GenerateWorldOptions {
  seed: number;
  students?: number;
  days?: number;
  model?: SimModelSpec;
  behaviorOverrides?: BehaviorOverrides;
}

export function generateWorld(opts: GenerateWorldOptions): SimWorld {
  const model = opts.model ?? SIM_MODEL;
  const studentsCount = opts.students ?? model.students.value;
  const days = opts.days ?? model.days.value;
  const lateTailMult = opts.behaviorOverrides?.lateTailMultiplier ?? 1;
  const pFollowMult = opts.behaviorOverrides?.pFollowMultiplier ?? 1;

  const worldRng = createRngStream(opts.seed, "world");
  const behaviorRng = createRngStream(opts.seed, "behavior");
  const tiebreakRng = createRngStream(opts.seed, "tiebreak");

  const hubs = model.hubs.map((h) => ({ ...h.value }));
  const templates = buildDailySlotTemplates(model.slotLengthMin.value);

  const slots: SimSlot[] = [];
  for (let day = 0; day < days; day++) {
    for (const hub of hubs) {
      for (const tpl of templates) {
        const startMin = day * MINUTES_PER_DAY + tpl.startMinOfDay;
        const endMin = day * MINUTES_PER_DAY + tpl.endMinOfDay;
        slots.push({
          id: `sim-d${day}-${hub.id}-s${String(tpl.indexInDay).padStart(2, "0")}`,
          day,
          indexInDay: tpl.indexInDay,
          hubId: hub.id,
          startMin,
          endMin,
          startsAt: new Date(SIM_BASE_EPOCH_MS + startMin * 60_000),
          endsAt: new Date(SIM_BASE_EPOCH_MS + endMin * 60_000),
          capacity: hub.capacityPerSlot,
        });
      }
    }
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const h of hubs) {
    if (h.lat < minLat) minLat = h.lat;
    if (h.lat > maxLat) maxLat = h.lat;
    if (h.lng < minLng) minLng = h.lng;
    if (h.lng > maxLng) maxLng = h.lng;
  }
  const latPad = 0.001;
  const lngPad = 0.001;

  const students: SimStudent[] = [];
  for (let i = 0; i < studentsCount; i++) {
    const id = `sim-stu-${String(i + 1).padStart(4, "0")}`;
    const reliable = worldRng.next() < model.reliableShare.value;
    const noShowProb = reliable
      ? model.reliableNoShowProb.value
      : model.unreliableNoShowProb.value;
    const lat = worldRng.uniform(minLat - latPad, maxLat + latPad);
    const lng = worldRng.uniform(minLng - lngPad, maxLng + lngPad);

    const byDist = [...hubs].sort((a, b) => {
      const da = haversineKm(lat, lng, a.lat, a.lng);
      const db = haversineKm(lat, lng, b.lat, b.lng);
      if (da !== db) return da - db;
      return a.id.localeCompare(b.id);
    });

    const nearest = byDist[0]!;
    const others = byDist.slice(1).map((h) => h.id);
    students.push({
      id,
      reliable,
      noShowProb,
      lat,
      lng,
      nearestHubId: nearest.id,
      otherHubIds: others,
    });
  }

  const lunchTemplates = templates.filter((t) => t.meal === "lunch");
  const dinnerTemplates = templates.filter((t) => t.meal === "dinner");
  const mix = resolveArrivalMix(model.arrivalMix.value, lateTailMult);

  const orders: SimOrder[] = [];
  let orderCounter = 0;

  for (let day = 0; day < days; day++) {
    for (const student of students) {
      if (worldRng.next() >= model.orderProbPerDay.value) {
        continue;
      }

      const isLunch = worldRng.next() < model.lunchShare.value;
      const mealTemplates = isLunch ? lunchTemplates : dinnerTemplates;
      const mean = isLunch
        ? model.lunchPeakMin.value
        : model.dinnerPeakMin.value;
      const sd = isLunch ? model.lunchSdMin.value : model.dinnerSdMin.value;
      const firstTpl = mealTemplates[0]!;
      const lastTpl = mealTemplates[mealTemplates.length - 1]!;
      const rawMinute = Math.round(worldRng.gaussian(mean, sd));
      const clampedMin = Math.max(
        firstTpl.startMinOfDay,
        Math.min(lastTpl.startMinOfDay, rawMinute),
      );
      const chosenTpl =
        mealTemplates.find(
          (t) => clampedMin >= t.startMinOfDay && clampedMin < t.endMinOfDay,
        ) ?? lastTpl;

      let hubId = student.nearestHubId;
      if (
        worldRng.next() >= model.nearestHubProb.value &&
        student.otherHubIds.length > 0
      ) {
        const pickIdx = tiebreakRng.int(0, student.otherHubIds.length - 1);
        hubId = student.otherHubIds[pickIdx]!;
      }

      const extraLeadMin = worldRng.int(0, 15);
      const slotStartMin = day * MINUTES_PER_DAY + chosenTpl.startMinOfDay;
      const placedAtMin = Math.max(
        day * MINUTES_PER_DAY,
        slotStartMin - model.orderLeadMin.value - extraLeadMin,
      );
      const optedIn = worldRng.next() < model.optInShare.value;

      const noShow = behaviorRng.next() < student.noShowProb;
      const mixDraw = behaviorRng.next();
      let delayMinutes: number;
      if (mixDraw < mix.onTimeShare) {
        delayMinutes = behaviorRng.uniform(mix.onTimeMin, mix.onTimeMax);
      } else if (mixDraw < mix.onTimeShare + mix.lateShare) {
        delayMinutes = behaviorRng.uniform(mix.lateMin, mix.lateMax);
      } else {
        delayMinutes = behaviorRng.uniform(mix.veryLateMin, mix.veryLateMax);
      }
      const followDraw = behaviorRng.next();
      const doorFailDraw = behaviorRng.next();

      orders.push({
        index: orderCounter++,
        day,
        studentId: student.id,
        hubId,
        slotIndexInDay: chosenTpl.indexInDay,
        placedAtMin,
        optedIn,
        noShow,
        delayMinutes,
        followDraw,
        doorFailDraw,
      });
    }
  }

  orders.sort((a, b) => {
    if (a.placedAtMin !== b.placedAtMin) {
      return a.placedAtMin - b.placedAtMin;
    }
    return a.index - b.index;
  });

  const worldHash = canonicalHash({
    seed: opts.seed,
    studentsCount,
    days,
    lateTailMult,
    pFollowMult,
    hubs,
    students,
    orders,
  });

  return {
    seed: opts.seed,
    baseEpochMs: SIM_BASE_EPOCH_MS,
    studentsCount,
    days,
    lateTailMultiplier: lateTailMult,
    pFollowMultiplier: pFollowMult,
    hubs,
    slots,
    students,
    orders,
    worldHash,
  };
}

export function skewWorldForPeakCongestion(
  world: SimWorld,
  model: SimModelSpec = SIM_MODEL,
): SimWorld {
  const templates = buildDailySlotTemplates(model.slotLengthMin.value);
  // Pick the 3 slots centered around the lunch peak (e.g. 12:40, 13:00, 13:20)
  const lunchTemplates = templates.filter((t) => t.meal === "lunch");
  const centerIdx = lunchTemplates.findIndex(
    (t) =>
      model.lunchPeakMin.value >= t.startMinOfDay &&
      model.lunchPeakMin.value < t.endMinOfDay,
  );
  const resolvedCenter =
    centerIdx >= 1 && centerIdx < lunchTemplates.length - 1 ? centerIdx : 1;
  const peakLunchSlots = [
    lunchTemplates[resolvedCenter - 1]!,
    lunchTemplates[resolvedCenter]!,
    lunchTemplates[resolvedCenter + 1]!,
  ];

  const skewRng = createRngStream(world.seed, "peak-skew");
  const skewedOrders = world.orders.map((ord) => {
    if (skewRng.next() >= model.peakSkewShare.value) {
      return { ...ord };
    }
    const targetSlot =
      peakLunchSlots[skewRng.int(0, peakLunchSlots.length - 1)]!;
    const leadDelta =
      ord.day * MINUTES_PER_DAY +
      templates[ord.slotIndexInDay]!.startMinOfDay -
      ord.placedAtMin;
    const newStartMin = ord.day * MINUTES_PER_DAY + targetSlot.startMinOfDay;
    return {
      ...ord,
      slotIndexInDay: targetSlot.indexInDay,
      placedAtMin: Math.max(ord.day * MINUTES_PER_DAY, newStartMin - leadDelta),
    };
  });

  skewedOrders.sort((a, b) => {
    if (a.placedAtMin !== b.placedAtMin) {
      return a.placedAtMin - b.placedAtMin;
    }
    return a.index - b.index;
  });

  return {
    ...world,
    orders: skewedOrders,
  };
}
