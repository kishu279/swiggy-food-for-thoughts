import { randomUUID } from "node:crypto";
import {
  DomainError,
  transition,
  type CreateOrderInput,
  type OrderDto,
  type OrderStatus,
} from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import type { Clock } from "../clock.js";
import type { AppConfig } from "../config.js";
import type { DemoSession } from "../http/auth.js";
import type { SwiggyPort } from "../swiggy/port.js";

export interface OrderServiceDeps {
  prisma: PrismaClient;
  swiggy: SwiggyPort;
  clock: Clock;
  config: AppConfig;
  emitOrderStatus?: (payload: {
    orderId: string;
    status: OrderStatus;
    at: Date;
  }) => void;
}

function toOrderDto(row: {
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

  const swiggyResult = await deps.swiggy.placeOrder({
    studentId,
    restaurantId: input.restaurantId,
    hubId: hub.id,
    slotId: slot.id,
  });

  const now = deps.clock.now();
  const orderId = `ord-${randomUUID()}`;
  const confirmedStatus = transition(
    { id: orderId, status: "CREATED" },
    "confirm",
    { now },
  );
  const holdUntil = new Date(
    slot.endsAt.getTime() + deps.config.HOLD_MINUTES * 60_000,
  );

  const created = await deps.prisma.$transaction(async (tx) => {
    const order = await tx.order.create({
      data: {
        id: orderId,
        studentId,
        hubId: hub.id,
        slotId: slot.id,
        pickupMode: "HUB",
        status: confirmedStatus,
        swiggyOrderRef: swiggyResult.swiggyOrderRef,
        holdUntil,
        createdAt: now,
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

    return order;
  });

  deps.emitOrderStatus?.({
    orderId: created.id,
    status: created.status,
    at: now,
  });

  return toOrderDto(created);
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
