import {
  AssignSlotResultSchema,
  DomainError,
  type AssignSlotResult,
  type OrderStatus,
} from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import type { Clock } from "../clock.js";
import { applyTransition } from "../domain/transitions.js";

export interface BatchPlanItem {
  id: string;
  hubId: string;
  slotId: string;
  status: OrderStatus;
}

export interface PlannedBatch {
  hubId: string;
  slotId: string;
  orderIds: string[];
}

export function planBatches(orders: readonly BatchPlanItem[]): PlannedBatch[] {
  const byKey = new Map<string, PlannedBatch>();

  for (const order of orders) {
    if (order.status !== "CONFIRMED") continue;
    const key = `${order.hubId}::${order.slotId}`;
    let batch = byKey.get(key);
    if (!batch) {
      batch = {
        hubId: order.hubId,
        slotId: order.slotId,
        orderIds: [],
      };
      byKey.set(key, batch);
    }
    batch.orderIds.push(order.id);
  }

  return [...byKey.values()];
}

export async function assignSlotBatch(
  deps: { prisma: PrismaClient; clock: Clock },
  slotId: string,
  riderId: string,
): Promise<AssignSlotResult> {
  const slot = await deps.prisma.slot.findUnique({ where: { id: slotId } });
  if (!slot) {
    throw new DomainError("SLOT_NOT_FOUND", `Slot "${slotId}" not found`);
  }

  const confirmedOrders = await deps.prisma.order.findMany({
    where: { slotId, status: "CONFIRMED" },
    orderBy: { createdAt: "asc" },
    select: { id: true, status: true },
  });

  if (confirmedOrders.length === 0) {
    return AssignSlotResultSchema.parse({ slotId, assignedCount: 0 });
  }

  const now = deps.clock.now();
  await deps.prisma.$transaction(async (tx) => {
    for (const order of confirmedOrders) {
      await applyTransition(
        tx,
        { id: order.id, status: order.status },
        "assign",
        { now },
        { riderId },
      );
    }
  });

  return AssignSlotResultSchema.parse({
    slotId,
    assignedCount: confirmedOrders.length,
  });
}
