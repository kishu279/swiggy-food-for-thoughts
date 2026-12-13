import { DomainError, type GroupStatus } from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { Clock } from "../clock.js";
import type { IdGen } from "../id-gen.js";
import type { EventBus } from "./events.js";
import { applyTransition, withTransactionAndEvents } from "./transitions.js";

export interface RiderGroupSummary {
  id: string;
  hubId: string;
  slotId: string;
  status: GroupStatus;
  memberCount: number;
  riderOrderCount: number;
  pendingArrivalCount: number;
}

export async function arriveAtHubForGroup(
  deps: {
    prisma: PrismaClient;
    clock: Clock;
    logger: Logger;
    eventBus?: EventBus;
    idGen?: IdGen;
  },
  input: { groupId: string; riderId: string },
): Promise<{ transitioned: number }> {
  const now = deps.clock.now();
  return withTransactionAndEvents(
    {
      prisma: deps.prisma,
      logger: deps.logger,
      ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
    },
    async (tx, afterCommit) => {
      const group = await tx.group.findUnique({
        where: { id: input.groupId },
        select: { id: true },
      });
      if (!group) {
        throw new DomainError(
          "NOT_FOUND",
          `Group "${input.groupId}" not found`,
        );
      }

      const eligibleOrders = await tx.order.findMany({
        where: {
          groupId: input.groupId,
          riderId: input.riderId,
          status: { in: ["ASSIGNED", "REDIRECTED"] },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, status: true },
      });

      for (const order of eligibleOrders) {
        await applyTransition(
          tx,
          { id: order.id, status: order.status },
          "arrive_hub",
          { now, afterCommit, ...(deps.idGen ? { idGen: deps.idGen } : {}) },
        );
      }

      return { transitioned: eligibleOrders.length };
    },
  );
}

export async function listGroupsForRider(
  prisma: PrismaClient,
  riderId: string,
): Promise<RiderGroupSummary[]> {
  const groups = await prisma.group.findMany({
    where: {
      orders: { some: { riderId } },
    },
    include: {
      orders: {
        select: { status: true, riderId: true },
      },
    },
    orderBy: { id: "asc" },
  });

  return groups.map((group) => {
    const memberCount = group.orders.filter(
      (o) => o.status !== "CANCELLED",
    ).length;
    const riderOrders = group.orders.filter((o) => o.riderId === riderId);
    const pendingArrivalCount = riderOrders.filter(
      (o) => o.status === "ASSIGNED" || o.status === "REDIRECTED",
    ).length;

    return {
      id: group.id,
      hubId: group.hubId,
      slotId: group.slotId,
      status: group.status,
      memberCount,
      riderOrderCount: riderOrders.length,
      pendingArrivalCount,
    };
  });
}
