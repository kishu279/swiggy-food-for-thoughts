import type { PrismaClient } from "@prisma/client";
import type { Clock } from "../clock.js";
import type { CampusRedis } from "../redis/client.js";
import { reconcileSlotCounters } from "./slots.js";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const DEMO_CAMPUS_ID = "campus-1";
export const DEMO_CAMPUS_NAME = "CV Raman Global University (Demo)";
export const DEMO_SLOT_CAPACITY = 8;

export const DEMO_HUBS = [
  {
    id: "hub-gate",
    name: "Main hostel gate",
    lat: 12.9716,
    lng: 77.5946,
    capacityPerSlot: DEMO_SLOT_CAPACITY,
  },
  {
    id: "hub-hostel",
    name: "Hostel reception / security desk",
    lat: 12.9731,
    lng: 77.5962,
    capacityPerSlot: DEMO_SLOT_CAPACITY,
  },
  {
    id: "hub-library",
    name: "Hostel block lobby",
    lat: 12.9744,
    lng: 77.5938,
    capacityPerSlot: DEMO_SLOT_CAPACITY,
  },
] as const;

interface SlotWindowSpec {
  hhmm: string;
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
}

const DEMO_SLOT_WINDOWS: readonly SlotWindowSpec[] = [
  // Lunch: 12:30 - 14:30 IST in 20-minute windows
  { hhmm: "1230", startHour: 12, startMinute: 30, endHour: 12, endMinute: 50 },
  { hhmm: "1250", startHour: 12, startMinute: 50, endHour: 13, endMinute: 10 },
  { hhmm: "1310", startHour: 13, startMinute: 10, endHour: 13, endMinute: 30 },
  { hhmm: "1330", startHour: 13, startMinute: 30, endHour: 13, endMinute: 50 },
  { hhmm: "1350", startHour: 13, startMinute: 50, endHour: 14, endMinute: 10 },
  { hhmm: "1410", startHour: 14, startMinute: 10, endHour: 14, endMinute: 30 },
  // Dinner: 19:30 - 21:30 IST in 20-minute windows
  { hhmm: "1930", startHour: 19, startMinute: 30, endHour: 19, endMinute: 50 },
  { hhmm: "1950", startHour: 19, startMinute: 50, endHour: 20, endMinute: 10 },
  { hhmm: "2010", startHour: 20, startMinute: 10, endHour: 20, endMinute: 30 },
  { hhmm: "2030", startHour: 20, startMinute: 30, endHour: 20, endMinute: 50 },
  { hhmm: "2050", startHour: 20, startMinute: 50, endHour: 21, endMinute: 10 },
  { hhmm: "2110", startHour: 21, startMinute: 10, endHour: 21, endMinute: 30 },
] as const;

export function getIstCalendarDate(
  now: Date,
  addDays = 0,
): { year: number; monthIndex: number; day: number; compactYmd: string } {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  const utcDay = new Date(
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate() + addDays,
    ),
  );
  const year = utcDay.getUTCFullYear();
  const monthIndex = utcDay.getUTCMonth();
  const day = utcDay.getUTCDate();
  const compactYmd = `${year}${String(monthIndex + 1).padStart(2, "0")}${String(day).padStart(2, "0")}`;
  return { year, monthIndex, day, compactYmd };
}

export function istWallTimeToUtc(
  year: number,
  monthIndex: number,
  day: number,
  hour: number,
  minute: number,
): Date {
  return new Date(
    Date.UTC(year, monthIndex, day, hour, minute, 0, 0) - IST_OFFSET_MS,
  );
}

export interface MaintenanceSummary {
  hubsEnsured: number;
  slotsCreated: number;
  slotsEnsured: number;
  countersReconciled: number;
}

export async function ensureDemoCampusAndSlots(deps: {
  prisma: PrismaClient;
  clock: Clock;
  daysAhead: number;
}): Promise<Omit<MaintenanceSummary, "countersReconciled">> {
  const now = deps.clock.now();

  await deps.prisma.campus.upsert({
    where: { id: DEMO_CAMPUS_ID },
    update: { name: DEMO_CAMPUS_NAME },
    create: { id: DEMO_CAMPUS_ID, name: DEMO_CAMPUS_NAME },
  });

  for (const hub of DEMO_HUBS) {
    await deps.prisma.hub.upsert({
      where: { id: hub.id },
      update: {
        campusId: DEMO_CAMPUS_ID,
        name: hub.name,
        lat: hub.lat,
        lng: hub.lng,
        capacityPerSlot: hub.capacityPerSlot,
      },
      create: {
        id: hub.id,
        campusId: DEMO_CAMPUS_ID,
        name: hub.name,
        lat: hub.lat,
        lng: hub.lng,
        capacityPerSlot: hub.capacityPerSlot,
      },
    });
  }

  const slotRows: Array<{
    id: string;
    hubId: string;
    startsAt: Date;
    endsAt: Date;
    capacity: number;
  }> = [];

  for (let offset = 0; offset <= deps.daysAhead; offset++) {
    const { year, monthIndex, day, compactYmd } = getIstCalendarDate(
      now,
      offset,
    );
    for (const hub of DEMO_HUBS) {
      for (const win of DEMO_SLOT_WINDOWS) {
        const startsAt = istWallTimeToUtc(
          year,
          monthIndex,
          day,
          win.startHour,
          win.startMinute,
        );
        const endsAt = istWallTimeToUtc(
          year,
          monthIndex,
          day,
          win.endHour,
          win.endMinute,
        );
        slotRows.push({
          id: `${hub.id}-${compactYmd}-${win.hhmm}`,
          hubId: hub.id,
          startsAt,
          endsAt,
          capacity: DEMO_SLOT_CAPACITY,
        });
      }
    }
  }

  const created = await deps.prisma.slot.createMany({
    data: slotRows,
    skipDuplicates: true,
  });

  return {
    hubsEnsured: DEMO_HUBS.length,
    slotsCreated: created.count,
    slotsEnsured: slotRows.length,
  };
}

export async function runMaintenance(deps: {
  prisma: PrismaClient;
  redis: CampusRedis;
  clock: Clock;
  daysAhead: number;
}): Promise<MaintenanceSummary> {
  await deps.clock.sync?.();
  const seeded = await ensureDemoCampusAndSlots({
    prisma: deps.prisma,
    clock: deps.clock,
    daysAhead: deps.daysAhead,
  });
  const countersReconciled = await reconcileSlotCounters(
    deps.redis,
    deps.prisma,
  );
  return {
    ...seeded,
    countersReconciled,
  };
}

export async function resetAndReseedDemo(deps: {
  prisma: PrismaClient;
  redis: CampusRedis;
  clock: Clock;
  daysAhead: number;
}): Promise<MaintenanceSummary> {
  await deps.prisma.$transaction([
    deps.prisma.metricEvent.deleteMany(),
    deps.prisma.feedback.deleteMany(),
    deps.prisma.redirect.deleteMany(),
    deps.prisma.riskEvent.deleteMany(),
    deps.prisma.pickupToken.deleteMany(),
    deps.prisma.groupMember.deleteMany(),
    deps.prisma.order.deleteMany(),
    deps.prisma.group.deleteMany(),
    deps.prisma.slot.deleteMany(),
    deps.prisma.hub.deleteMany(),
    deps.prisma.campus.deleteMany(),
  ]);

  const existingSlotKeys = await deps.redis.keys("slot:*:booked");
  const keysToDelete = [
    ...existingSlotKeys,
    "demo:clock:offsetMs",
    "risk:tick:lock",
    "risk:tick:lazy:gate",
    "risk:lastrun",
  ];
  if (keysToDelete.length > 0) {
    await deps.redis.del(...keysToDelete);
  }

  return runMaintenance(deps);
}
