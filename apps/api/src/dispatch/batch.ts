import {
  AssignSlotResultSchema,
  DomainError,
  type AssignSlotResult,
  type OrderStatus,
} from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { Clock } from "../clock.js";
import type { IdGen } from "../id-gen.js";
import {
  noopEventBus,
  safePublishGroupUpdated,
  safePublishOrderStatus,
  type EventBus,
  type GroupUpdatedEvent,
} from "../domain/events.js";
import {
  applyTransition,
  type TransitionOutcome,
} from "../domain/transitions.js";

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
  deps: {
    prisma: PrismaClient;
    clock: Clock;
    logger?: Logger;
    eventBus?: EventBus;
    idGen?: IdGen;
  },
  slotId: string,
  riderId: string,
): Promise<AssignSlotResult> {
  const slot = await deps.prisma.slot.findUnique({ where: { id: slotId } });
  if (!slot) {
    throw new DomainError("SLOT_NOT_FOUND", `Slot "${slotId}" not found`);
  }

  const confirmedOrders = await deps.prisma.order.findMany({
    where: { slotId, status: "CONFIRMED" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, status: true },
  });

  if (confirmedOrders.length === 0) {
    return AssignSlotResultSchema.parse({ slotId, assignedCount: 0 });
  }

  const now = deps.clock.now();
  const outcomes: TransitionOutcome[] = await deps.prisma.$transaction(
    async (tx) => {
      const list: TransitionOutcome[] = [];
      for (const order of confirmedOrders) {
        const outcome = await applyTransition(
          tx,
          { id: order.id, status: order.status },
          "assign",
          { now, ...(deps.idGen ? { idGen: deps.idGen } : {}) },
          { riderId },
        );
        list.push(outcome);
      }
      return list;
    },
  );

  const bus = deps.eventBus ?? noopEventBus;
  const groupLatest = new Map<string, GroupUpdatedEvent>();

  for (const outcome of outcomes) {
    if (deps.logger) {
      await safePublishOrderStatus(bus, deps.logger, {
        orderId: outcome.orderId,
        hubId: outcome.hubId,
        groupId: outcome.groupId,
        status: outcome.status,
        at: outcome.at,
      });
    } else {
      await bus.publishOrderStatus({
        orderId: outcome.orderId,
        hubId: outcome.hubId,
        groupId: outcome.groupId,
        status: outcome.status,
        at: outcome.at,
      });
    }
    if (outcome.groupUpdate) {
      groupLatest.set(outcome.groupUpdate.groupId, outcome.groupUpdate);
    }
  }

  for (const groupUpdate of groupLatest.values()) {
    if (deps.logger) {
      await safePublishGroupUpdated(bus, deps.logger, groupUpdate);
    } else {
      await bus.publishGroupUpdated(groupUpdate);
    }
  }

  return AssignSlotResultSchema.parse({
    slotId,
    assignedCount: confirmedOrders.length,
  });
}
