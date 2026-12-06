import {
  DomainError,
  transition,
  type MetricEventType,
  type OrderEvent,
  type OrderStatus,
  type StatefulOrder,
} from "@campus-drop/shared";
import type { Prisma } from "@prisma/client";

export interface TransitionHooks {
  now: Date;
  emitOrderStatus?: (payload: {
    orderId: string;
    status: OrderStatus;
    at: Date;
  }) => void;
}

const METRIC_BY_EVENT: Partial<Record<OrderEvent, MetricEventType>> = {
  confirm: "order_created",
  pickup: "pickup_success",
  flag_failed: "failed_pickup",
};

export async function applyTransition(
  tx: Prisma.TransactionClient,
  order: StatefulOrder,
  event: OrderEvent,
  hooks: TransitionHooks,
  extraData?: { riderId?: string },
): Promise<OrderStatus> {
  const nextStatus = transition(order, event, { now: hooks.now });

  const result = await tx.order.updateMany({
    where: { id: order.id, status: order.status },
    data: {
      status: nextStatus,
      ...(nextStatus === "READY" ? { readyAt: hooks.now } : {}),
      ...(nextStatus === "PICKED_UP" ? { pickedUpAt: hooks.now } : {}),
      ...(extraData?.riderId !== undefined
        ? { riderId: extraData.riderId }
        : {}),
    },
  });

  if (result.count === 0) {
    throw new DomainError(
      "ILLEGAL_TRANSITION",
      `Concurrent or stale state for order "${order.id}" (expected "${order.status}")`,
    );
  }

  const metricType = METRIC_BY_EVENT[event];
  if (metricType !== undefined) {
    await tx.metricEvent.create({
      data: {
        id: `me-${order.id}-${event}-${hooks.now.getTime()}`,
        type: metricType,
        orderId: order.id,
        at: hooks.now,
      },
    });
  }

  hooks.emitOrderStatus?.({
    orderId: order.id,
    status: nextStatus,
    at: hooks.now,
  });

  return nextStatus;
}
