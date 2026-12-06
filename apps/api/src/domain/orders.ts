import { randomUUID } from "node:crypto";
import {
  DomainError,
  transition,
  type CreateOrderInput,
  type OrderDto,
  type OrderStatus,
} from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { Clock } from "../clock.js";
import type { AppConfig } from "../config.js";
import type { DemoSession } from "../http/auth.js";
import {
  bookSlotCapacity,
  decrSlotCounter,
  type CampusRedis,
} from "../redis/client.js";
import type { SwiggyPort } from "../swiggy/port.js";
import {
  noopEventBus,
  safePublishGroupUpdated,
  safePublishOrderStatus,
  type EventBus,
} from "./events.js";
import { applyTransition, syncGroupStatusInTx } from "./transitions.js";

export interface OrderServiceDeps {
  prisma: PrismaClient;
  redis: CampusRedis;
  swiggy: SwiggyPort;
  clock: Clock;
  config: AppConfig;
  logger: Logger;
  eventBus?: EventBus;
}

export function toOrderDto(row: {
  id: string;
  studentId: string;
  hubId: string;
  slotId: string;
  groupId: string | null;
  pickupMode: "HUB" | "DOOR";
  status: OrderStatus;
  swiggyOrderRef: string;
  holdUntil: Date;
  createdAt: Date;
  readyAt: Date | null;
  pickedUpAt: Date | null;
}): OrderDto {
  return {
    id: row.id,
    studentId: row.studentId,
    hubId: row.hubId,
    slotId: row.slotId,
    groupId: row.groupId,
    pickupMode: row.pickupMode,
    status: row.status,
    swiggyOrderRef: row.swiggyOrderRef,
    holdUntil: row.holdUntil.toISOString(),
    createdAt: row.createdAt.toISOString(),
    readyAt: row.readyAt ? row.readyAt.toISOString() : null,
    pickedUpAt: row.pickedUpAt ? row.pickedUpAt.toISOString() : null,
  };
}

export async function createOrder(
  deps: OrderServiceDeps,
  input: CreateOrderInput,
  studentId: string,
): Promise<OrderDto> {
  if (input.pickupMode !== "HUB") {
    throw new DomainError(
      "PICKUP_MODE_UNSUPPORTED",
      "Only HUB pickupMode is supported",
    );
  }

  const hub = await deps.prisma.hub.findUnique({ where: { id: input.hubId } });
  if (!hub) {
    throw new DomainError("HUB_NOT_FOUND", `Hub "${input.hubId}" not found`);
  }

  const slot = await deps.prisma.slot.findUnique({
    where: { id: input.slotId },
  });
  if (!slot) {
    throw new DomainError("SLOT_NOT_FOUND", `Slot "${input.slotId}" not found`);
  }
  if (slot.hubId !== hub.id) {
    throw new DomainError(
      "SLOT_HUB_MISMATCH",
      `Slot "${slot.id}" does not belong to hub "${hub.id}"`,
    );
  }

  await bookSlotCapacity(deps.redis, deps.prisma, slot.id, slot.capacity);

  const orderId = `ord-${randomUUID()}`;
  try {
    const swiggyResult = await deps.swiggy.placeOrder({
      studentId,
      restaurantId: input.restaurantId,
      hubId: hub.id,
      slotId: slot.id,
    });

    const now = deps.clock.now();
    const confirmedStatus = transition(
      { id: orderId, status: "CREATED" },
      "confirm",
      { now },
    );
    const holdUntil = new Date(
      slot.endsAt.getTime() + deps.config.HOLD_MINUTES * 60_000,
    );

    const { order, groupUpdate } = await deps.prisma.$transaction(
      async (tx) => {
        const candidateGroupId = `grp-${randomUUID()}`;
        await tx.$executeRaw`
          INSERT INTO "Group" ("id", "hubId", "slotId", "status")
          VALUES (${candidateGroupId}, ${hub.id}, ${slot.id}, 'FORMING'::"GroupStatus")
          ON CONFLICT ("hubId", "slotId") DO NOTHING
        `;
        const group = await tx.group.findUniqueOrThrow({
          where: { hubId_slotId: { hubId: hub.id, slotId: slot.id } },
        });

        const createdOrder = await tx.order.create({
          data: {
            id: orderId,
            studentId,
            hubId: hub.id,
            slotId: slot.id,
            groupId: group.id,
            pickupMode: "HUB",
            status: confirmedStatus,
            swiggyOrderRef: swiggyResult.swiggyOrderRef,
            holdUntil,
            createdAt: now,
          },
        });

        await tx.groupMember.create({
          data: {
            groupId: group.id,
            orderId,
            optedIn: false,
          },
        });

        await tx.metricEvent.create({
          data: {
            id: `me-${orderId}-confirm-${now.getTime()}`,
            type: "order_created",
            orderId,
            at: now,
          },
        });

        const snapshot =
          group.status === "FORMING"
            ? {
                groupId: group.id,
                status: "FORMING" as const,
                memberCount: await tx.order.count({
                  where: {
                    groupId: group.id,
                    status: { not: "CANCELLED" },
                  },
                }),
              }
            : await syncGroupStatusInTx(tx, group.id);
        return { order: createdOrder, groupUpdate: snapshot };
      },
    );

    const bus = deps.eventBus ?? noopEventBus;
    await safePublishOrderStatus(bus, deps.logger, {
      orderId: order.id,
      hubId: order.hubId,
      groupId: order.groupId,
      status: order.status,
      at: now,
    });
    await safePublishGroupUpdated(bus, deps.logger, groupUpdate);

    return toOrderDto(order);
  } catch (err) {
    try {
      await decrSlotCounter(deps.redis, slot.id);
    } catch (compErr) {
      const at = deps.clock.now();
      deps.logger.error(
        { slotId: slot.id, orderId, err: compErr },
        "Slot counter compensation failed",
      );
      await deps.prisma.metricEvent
        .create({
          data: {
            id: `me-comp-fail-${orderId}-${at.getTime()}`,
            type: "counter_compensation_failed",
            at,
          },
        })
        .catch(() => undefined);
    }
    throw err;
  }
}

export async function cancelOrder(
  deps: OrderServiceDeps,
  orderId: string,
  studentId: string,
): Promise<OrderDto> {
  const existing = await deps.prisma.order.findUnique({
    where: { id: orderId },
  });
  if (!existing || existing.studentId !== studentId) {
    throw new DomainError("ORDER_NOT_FOUND", `Order "${orderId}" not found`);
  }

  const now = deps.clock.now();
  const { updated, outcome } = await deps.prisma.$transaction(async (tx) => {
    const transOutcome = await applyTransition(
      tx,
      { id: existing.id, status: existing.status },
      "cancel",
      { now },
    );

    await tx.metricEvent.create({
      data: {
        id: `me-${existing.id}-cancel-${now.getTime()}`,
        type: "order_cancelled",
        orderId: existing.id,
        at: now,
      },
    });

    const row = await tx.order.findUniqueOrThrow({
      where: { id: existing.id },
    });
    return { updated: row, outcome: transOutcome };
  });

  await decrSlotCounter(deps.redis, existing.slotId);

  const bus = deps.eventBus ?? noopEventBus;
  await safePublishOrderStatus(bus, deps.logger, {
    orderId: outcome.orderId,
    hubId: outcome.hubId,
    groupId: outcome.groupId,
    status: outcome.status,
    at: outcome.at,
  });
  if (outcome.groupUpdate) {
    await safePublishGroupUpdated(bus, deps.logger, outcome.groupUpdate);
  }

  return toOrderDto(updated);
}

export async function listOrdersForStudent(
  prisma: PrismaClient,
  studentId: string,
): Promise<OrderDto[]> {
  const rows = await prisma.order.findMany({
    where: { studentId },
    orderBy: { createdAt: "desc" },
  });
  return rows.map(toOrderDto);
}

export async function getOrderForSession(
  prisma: PrismaClient,
  orderId: string,
  session: DemoSession,
): Promise<OrderDto> {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) {
    throw new DomainError("ORDER_NOT_FOUND", `Order "${orderId}" not found`);
  }
  if (session.role === "student" && order.studentId !== session.studentId) {
    throw new DomainError("ORDER_NOT_FOUND", `Order "${orderId}" not found`);
  }
  return toOrderDto(order);
}
