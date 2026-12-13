import {
  deriveGroupStatus,
  DomainError,
  transition,
  type GroupStatus,
  type MetricEventType,
  type OrderEvent,
  type OrderStatus,
  type StatefulOrder,
} from "@campus-drop/shared";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { IdGen } from "../id-gen.js";
import { AfterCommitQueue, type EventBus, noopEventBus } from "./events.js";
import { recordMetric } from "./metrics.js";

export interface TransitionHooks {
  now: Date;
  afterCommit?: AfterCommitQueue;
  idGen?: IdGen;
}

export interface GroupSnapshot {
  groupId: string;
  memberCount: number;
  status: GroupStatus;
}

export interface TransitionOutcome {
  orderId: string;
  hubId: string;
  groupId: string | null;
  status: OrderStatus;
  at: Date;
  groupUpdate?: GroupSnapshot;
}

const METRIC_BY_EVENT: Partial<Record<OrderEvent, MetricEventType>> = {
  confirm: "order_created",
  pickup: "pickup_success",
  flag_failed: "failed_pickup",
};

export async function syncGroupStatusInTx(
  tx: Prisma.TransactionClient,
  groupId: string,
): Promise<GroupSnapshot> {
  await tx.$queryRaw`SELECT id FROM "Group" WHERE id = ${groupId} FOR UPDATE`;
  const members = await tx.order.findMany({
    where: { groupId },
    select: { status: true },
  });
  const statuses = members.map((m) => m.status);
  const status = deriveGroupStatus(statuses);
  const memberCount = statuses.filter((s) => s !== "CANCELLED").length;
  await tx.group.update({
    where: { id: groupId },
    data: { status },
  });
  return { groupId, memberCount, status };
}

export async function applyTransition(
  tx: Prisma.TransactionClient,
  order: StatefulOrder,
  event: OrderEvent,
  hooks: TransitionHooks,
  extraData?: { riderId?: string },
): Promise<TransitionOutcome> {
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
    await recordMetric(
      tx,
      {
        type: metricType,
        orderId: order.id,
        dedupeKey: `${metricType}:${order.id}`,
        at: hooks.now,
      },
      hooks.idGen,
    );
  }

  const orderRow = await tx.order.findUniqueOrThrow({
    where: { id: order.id },
    select: { hubId: true, groupId: true, pickupMode: true },
  });

  let groupUpdate: GroupSnapshot | undefined;
  if (orderRow.groupId !== null) {
    groupUpdate = await syncGroupStatusInTx(tx, orderRow.groupId);
  }

  if (nextStatus === "AT_HUB" && orderRow.groupId !== null) {
    await tx.$executeRaw`
      UPDATE "Group"
      SET "firstAtHubAt" = ${hooks.now}
      WHERE "id" = ${orderRow.groupId} AND "firstAtHubAt" IS NULL
    `;
  }

  if (nextStatus === "READY" && orderRow.groupId !== null) {
    const groupRow = await tx.group.findUnique({
      where: { id: orderRow.groupId },
      select: { firstAtHubAt: true },
    });
    if (groupRow?.firstAtHubAt) {
      const waitSeconds = Math.max(
        0,
        (hooks.now.getTime() - groupRow.firstAtHubAt.getTime()) / 1000,
      );
      await recordMetric(
        tx,
        {
          type: "rider_wait_seconds",
          orderId: order.id,
          valueNum: waitSeconds,
          dedupeKey: `rider_wait:${orderRow.groupId}`,
          at: hooks.now,
        },
        hooks.idGen,
      );
    }
  }

  if (nextStatus === "PICKED_UP") {
    if (orderRow.pickupMode === "HUB") {
      await recordMetric(
        tx,
        {
          type: "door_equivalent_stop",
          orderId: order.id,
          dedupeKey: `door_stop:${order.id}`,
          at: hooks.now,
        },
        hooks.idGen,
      );
    }
    const redirectRow = await tx.redirect.findFirst({
      where: { orderId: order.id },
      select: { id: true },
    });
    if (redirectRow !== null) {
      await recordMetric(
        tx,
        {
          type: "redirect_saved",
          orderId: order.id,
          dedupeKey: `redirect_saved:${order.id}`,
          at: hooks.now,
        },
        hooks.idGen,
      );
    }
  }

  const outcome: TransitionOutcome = {
    orderId: order.id,
    hubId: orderRow.hubId,
    groupId: orderRow.groupId,
    status: nextStatus,
    at: hooks.now,
    ...(groupUpdate ? { groupUpdate } : {}),
  };

  if (hooks.afterCommit) {
    hooks.afterCommit.enqueueOrderStatus({
      orderId: outcome.orderId,
      hubId: outcome.hubId,
      groupId: outcome.groupId,
      status: outcome.status,
      at: outcome.at,
    });
    if (outcome.groupUpdate) {
      hooks.afterCommit.enqueueGroupUpdated(outcome.groupUpdate);
    }
  }

  return outcome;
}

export async function withTransactionAndEvents<T>(
  deps: {
    prisma: PrismaClient;
    eventBus?: EventBus;
    logger: Logger;
  },
  fn: (
    tx: Prisma.TransactionClient,
    afterCommit: AfterCommitQueue,
  ) => Promise<T>,
  caller?: {
    tx: Prisma.TransactionClient;
    afterCommit?: AfterCommitQueue;
  },
): Promise<T> {
  if (caller) {
    const queue = caller.afterCommit ?? new AfterCommitQueue();
    return fn(caller.tx, queue);
  }

  const queue = new AfterCommitQueue();
  const result = await deps.prisma.$transaction((tx) => fn(tx, queue));
  await queue.flush(deps.eventBus ?? noopEventBus, deps.logger);
  return result;
}
