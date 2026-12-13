import {
  CAPACITY_STATUSES,
  DomainError,
  SlotDtoSchema,
  type SlotDto,
} from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import {
  ensureSlotCounter,
  slotBookedKey,
  type CampusRedis,
} from "../redis/client.js";

export async function reconcileSlotCounters(
  redis: CampusRedis,
  prisma: PrismaClient,
): Promise<number> {
  const [slots, counts] = await Promise.all([
    prisma.slot.findMany({ select: { id: true } }),
    prisma.order.groupBy({
      by: ["slotId"],
      where: { status: { in: [...CAPACITY_STATUSES] } },
      _count: { _all: true },
    }),
  ]);

  const countBySlot = new Map<string, number>();
  for (const row of counts) {
    countBySlot.set(row.slotId, row._count._all);
  }

  for (const slot of slots) {
    const booked = countBySlot.get(slot.id) ?? 0;
    try {
      await redis.set(slotBookedKey(slot.id), String(booked));
    } catch {
      throw new DomainError("REDIS_UNAVAILABLE", "Redis is unavailable");
    }
  }

  return slots.length;
}

export async function listSlotsForHub(
  prisma: PrismaClient,
  redis: CampusRedis,
  hubId: string,
): Promise<SlotDto[]> {
  const hub = await prisma.hub.findUnique({ where: { id: hubId } });
  if (!hub) {
    throw new DomainError("HUB_NOT_FOUND", `Hub "${hubId}" not found`);
  }

  const slots = await prisma.slot.findMany({
    where: { hubId },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
  });

  const results: SlotDto[] = [];
  for (const slot of slots) {
    await ensureSlotCounter(redis, prisma, slot.id);
    let rawBooked: string | null;
    try {
      rawBooked = await redis.get(slotBookedKey(slot.id));
    } catch {
      throw new DomainError("REDIS_UNAVAILABLE", "Redis is unavailable");
    }
    const booked = Math.max(0, Number(rawBooked ?? "0"));
    const remaining = Math.max(0, slot.capacity - booked);
    results.push(
      SlotDtoSchema.parse({
        id: slot.id,
        hubId: slot.hubId,
        startsAt: slot.startsAt.toISOString(),
        endsAt: slot.endsAt.toISOString(),
        capacity: slot.capacity,
        booked,
        remaining,
      }),
    );
  }

  return results;
}
