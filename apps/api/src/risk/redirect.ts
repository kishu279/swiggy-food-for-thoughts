import { DomainError } from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { Clock } from "../clock.js";
import type { AppConfig } from "../config.js";
import {
  AfterCommitQueue,
  type EventBus,
  noopEventBus,
} from "../domain/events.js";
import { recordMetric } from "../domain/metrics.js";
import { applyTransition, syncGroupStatusInTx } from "../domain/transitions.js";
import { type IdGen, uuidIdGen } from "../id-gen.js";
import {
  bookSlotCapacity,
  type CampusRedis,
  decrSlotCounter,
} from "../redis/client.js";
import type { RedirectTargetRef } from "./score.js";

export interface RedirectCandidateSlot {
  hubId: string;
  hubName: string;
  lat: number;
  lng: number;
  slotId: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
}

export type RedirectOrderResult =
  | { outcome: "REDIRECTED"; target: RedirectTargetRef; redirectId: string }
  | { outcome: "NO_CAPACITY" }
  | { outcome: "SKIPPED_STATE_CHANGED" }
  | { outcome: "REDIS_UNAVAILABLE" };

const EARTH_RADIUS_KM = 6371;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function pickRedirectTargets(input: {
  currentHub: { id: string; lat: number; lng: number };
  candidates: readonly RedirectCandidateSlot[];
  now: Date;
  lookaheadMinutes: number;
}): RedirectTargetRef[] {
  const maxStartMs = input.now.getTime() + input.lookaheadMinutes * 60_000;
  return input.candidates
    .filter(
      (c) =>
        c.hubId !== input.currentHub.id &&
        c.endsAt.getTime() > input.now.getTime() &&
        c.startsAt.getTime() <= maxStartMs,
    )
    .map((c) => ({
      hubId: c.hubId,
      hubName: c.hubName,
      slotId: c.slotId,
      slotStartsAt: c.startsAt,
      slotEndsAt: c.endsAt,
      capacity: c.capacity,
      distanceKm: haversineKm(
        input.currentHub.lat,
        input.currentHub.lng,
        c.lat,
        c.lng,
      ),
    }))
    .sort((a, b) => {
      if (a.distanceKm !== b.distanceKm) {
        return a.distanceKm - b.distanceKm;
      }
      const startDiff = a.slotStartsAt.getTime() - b.slotStartsAt.getTime();
      if (startDiff !== 0) {
        return startDiff;
      }
      return a.slotId.localeCompare(b.slotId);
    })
    .slice(0, 3);
}

export async function redirectOrder(
  deps: {
    prisma: PrismaClient;
    redis: CampusRedis;
    config: AppConfig;
    clock: Clock;
    logger: Logger;
    eventBus?: EventBus;
    idGen?: IdGen;
  },
  input: {
    orderId: string;
    candidates: readonly RedirectTargetRef[];
    score: number;
    factors: Record<string, number>;
    message: string;
  },
): Promise<RedirectOrderResult> {
  const idGen = deps.idGen ?? uuidIdGen;
  let reservedTarget: RedirectTargetRef | null = null;
  for (const candidate of input.candidates) {
    try {
      await bookSlotCapacity(
        deps.redis,
        deps.prisma,
        candidate.slotId,
        candidate.capacity,
      );
      reservedTarget = candidate;
      break;
    } catch (err) {
      if (err instanceof DomainError && err.code === "SLOT_FULL") {
        continue;
      }
      if (err instanceof DomainError && err.code === "REDIS_UNAVAILABLE") {
        deps.logger.error(
          { orderId: input.orderId, slotId: candidate.slotId, err },
          "Redis unavailable during redirect target booking",
        );
        return { outcome: "REDIS_UNAVAILABLE" };
      }
      throw err;
    }
  }

  if (!reservedTarget) {
    return { outcome: "NO_CAPACITY" };
  }

  const now = deps.clock.now();
  const afterCommit = new AfterCommitQueue();
  const redirectId = `red-${idGen.next()}`;

  let sourceSlotId = "";
  try {
    const txResult = await deps.prisma.$transaction(async (tx) => {
      // Lock Order before Group rows to match scan/transition lock order and prevent deadlocks
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${input.orderId} FOR UPDATE`;

      const order = await tx.order.findUnique({
        where: { id: input.orderId },
        select: {
          id: true,
          status: true,
          hubId: true,
          slotId: true,
          groupId: true,
        },
      });

      if (
        !order ||
        (order.status !== "READY" && order.status !== "FAILED_PICKUP")
      ) {
        throw new DomainError(
          "ILLEGAL_TRANSITION",
          `Order "${input.orderId}" is not eligible for redirect`,
        );
      }

      sourceSlotId = order.slotId;
      const sourceHubId = order.hubId;
      const sourceGroupId = order.groupId;

      const candidateGroupId = `grp-${idGen.next()}`;
      await tx.$executeRaw`
        INSERT INTO "Group" ("id", "hubId", "slotId", "status")
        VALUES (${candidateGroupId}, ${reservedTarget.hubId}, ${reservedTarget.slotId}, 'FORMING'::"GroupStatus")
        ON CONFLICT ("hubId", "slotId") DO NOTHING
      `;
      const targetGroup = await tx.group.findUniqueOrThrow({
        where: {
          hubId_slotId: {
            hubId: reservedTarget.hubId,
            slotId: reservedTarget.slotId,
          },
        },
      });

      // Lock both group rows in ascending id order to avoid deadlocks
      const groupIdsToLock = Array.from(
        new Set(
          sourceGroupId ? [sourceGroupId, targetGroup.id] : [targetGroup.id],
        ),
      ).sort();
      for (const gid of groupIdsToLock) {
        await tx.$queryRaw`SELECT id FROM "Group" WHERE id = ${gid} FOR UPDATE`;
      }

      await applyTransition(
        tx,
        { id: order.id, status: order.status },
        "redirect",
        { now, idGen },
      );

      const newHoldUntil = new Date(
        reservedTarget.slotEndsAt.getTime() + deps.config.HOLD_MINUTES * 60_000,
      );

      await tx.order.update({
        where: { id: order.id },
        data: {
          hubId: reservedTarget.hubId,
          slotId: reservedTarget.slotId,
          groupId: targetGroup.id,
          holdUntil: newHoldUntil,
        },
      });

      await tx.groupMember.upsert({
        where: { orderId: order.id },
        create: {
          groupId: targetGroup.id,
          orderId: order.id,
          optedIn: false,
        },
        update: {
          groupId: targetGroup.id,
        },
      });

      await tx.redirect.create({
        data: {
          id: redirectId,
          orderId: order.id,
          fromHubId: sourceHubId,
          fromSlotId: sourceSlotId,
          toHubId: reservedTarget.hubId,
          toSlotId: reservedTarget.slotId,
          action: "MOVE_TO_NEAREST_HUB",
          at: now,
        },
      });

      await tx.riskEvent.create({
        data: {
          id: `re-${idGen.next()}`,
          orderId: order.id,
          score: input.score,
          factors: input.factors,
          action: "MOVE_TO_NEAREST_HUB",
          at: now,
        },
      });

      for (const gid of groupIdsToLock) {
        const snapshot = await syncGroupStatusInTx(tx, gid);
        afterCommit.enqueueGroupUpdated(snapshot);
      }

      // Ensure order.status reflects target groupId and enqueue risk.redirect
      afterCommit.enqueueOrderStatus({
        orderId: order.id,
        hubId: reservedTarget.hubId,
        groupId: targetGroup.id,
        status: "REDIRECTED",
        at: now,
      });
      afterCommit.enqueueRiskRedirect({
        orderId: order.id,
        action: "MOVE_TO_NEAREST_HUB",
        message: input.message,
      });

      return { sourceSlotId };
    });

    await afterCommit.flush(deps.eventBus ?? noopEventBus, deps.logger);

    try {
      await decrSlotCounter(deps.redis, txResult.sourceSlotId);
    } catch (releaseErr) {
      deps.logger.error(
        {
          orderId: input.orderId,
          sourceSlotId: txResult.sourceSlotId,
          err: releaseErr,
        },
        "Failed to release source slot counter after redirect",
      );
      await recordMetric(
        deps.prisma,
        {
          type: "counter_release_failed",
          orderId: input.orderId,
          at: now,
        },
        idGen,
      );
    }

    return {
      outcome: "REDIRECTED",
      target: reservedTarget,
      redirectId,
    };
  } catch (err) {
    try {
      await decrSlotCounter(deps.redis, reservedTarget.slotId);
    } catch (compErr) {
      deps.logger.error(
        {
          orderId: input.orderId,
          targetSlotId: reservedTarget.slotId,
          err: compErr,
        },
        "Failed to compensate target slot counter after redirect error",
      );
    }

    if (err instanceof DomainError && err.code === "ILLEGAL_TRANSITION") {
      return { outcome: "SKIPPED_STATE_CHANGED" };
    }
    throw err;
  }
}
