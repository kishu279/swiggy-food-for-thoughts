import { randomUUID } from "node:crypto";
import {
  CAPACITY_STATUSES,
  type RedirectSuggestion,
  type RiskActionType,
} from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { Clock } from "../clock.js";
import type { AppConfig } from "../config.js";
import {
  type EventBus,
  noopEventBus,
  safePublishRiskRedirect,
} from "../domain/events.js";
import {
  applyTransition,
  withTransactionAndEvents,
} from "../domain/transitions.js";
import { type IdGen, uuidIdGen } from "../id-gen.js";
import {
  type CampusRedis,
  ensureSlotCounter,
  slotBookedKey,
} from "../redis/client.js";
import { DEFAULT_RISK_PARAMS, type RiskParams } from "./params.js";
import {
  pickRedirectTargets,
  type RedirectCandidateSlot,
  redirectOrder,
} from "./redirect.js";
import { chooseAction, scoreRisk } from "./score.js";

export type RiskBand = "WARN" | "REDIRECT";
export type LatenessBucket = "<10" | "10-20" | ">20";

export interface RiskDraftInput {
  action: RiskActionType;
  riskBand: RiskBand;
  latenessBucket: LatenessBucket;
  targetHubName?: string;
}

export interface RiskMessageDrafter {
  draft(input: RiskDraftInput): Promise<RedirectSuggestion>;
}

export function templateSuggestion(input: RiskDraftInput): RedirectSuggestion {
  const tone: "neutral" | "urgent" =
    input.riskBand === "REDIRECT" ? "urgent" : "neutral";
  switch (input.action) {
    case "MOVE_TO_NEAREST_HUB":
      return {
        message: `Your order was redirected to ${input.targetHubName ?? "a nearby hub"} for faster pickup.`,
        tone,
      };
    case "NOTIFY_GROUP_MEMBER":
      return {
        message:
          "A group order at this hub is nearing its pickup window; check if you can help coordinate pickup.",
        tone: "neutral",
      };
    case "EXTEND_HOLD":
      return {
        message:
          "Your pickup hold window has been extended. Please pick up your order soon.",
        tone,
      };
    case "NO_ACTION":
      return {
        message: "Order pickup window is active.",
        tone: "neutral",
      };
  }
}

export const templateDrafter: RiskMessageDrafter = {
  async draft(input) {
    return templateSuggestion(input);
  },
};

export interface RiskTickResult {
  skipped: boolean;
  failedCount: number;
  warnedCount: number;
  redirectedCount: number;
}

const RISK_LOCK_KEY = "risk:tick:lock";
const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
else
  return 0
end
`;

function toLatenessBucket(minutes: number): LatenessBucket {
  if (minutes < 10) return "<10";
  if (minutes <= 20) return "10-20";
  return ">20";
}

async function acquireRiskLock(
  redis: CampusRedis,
  token: string,
  ttlMs: number,
  logger: Logger,
): Promise<boolean> {
  try {
    const res = await redis.set(RISK_LOCK_KEY, token, "PX", ttlMs, "NX");
    return res === "OK";
  } catch (err) {
    logger.warn({ err }, "Failed to acquire risk tick Redis lock");
    return false;
  }
}

async function releaseRiskLock(
  redis: CampusRedis,
  token: string,
  logger: Logger,
): Promise<void> {
  try {
    await redis.eval(RELEASE_LOCK_LUA, 1, RISK_LOCK_KEY, token);
  } catch (err) {
    logger.warn({ err }, "Failed to release risk tick Redis lock");
  }
}

export interface RunRiskTickOptions {
  scoring?: boolean;
}

export async function runRiskTick(
  deps: {
    prisma: PrismaClient;
    redis: CampusRedis;
    config: AppConfig;
    clock: Clock;
    logger: Logger;
    eventBus?: EventBus;
    drafter?: RiskMessageDrafter;
    params?: RiskParams;
    idGen?: IdGen;
  },
  overrideNow?: Date,
  opts?: RunRiskTickOptions,
): Promise<RiskTickResult> {
  if (!overrideNow) {
    await deps.clock.sync?.();
  }
  const now = overrideNow ?? deps.clock.now();
  const params = deps.params ?? DEFAULT_RISK_PARAMS;
  const drafter = deps.drafter ?? templateDrafter;
  const eventBus = deps.eventBus ?? noopEventBus;
  const idGen = deps.idGen ?? uuidIdGen;
  const scoringEnabled = opts?.scoring ?? true;
  const lockToken = randomUUID();
  const lockTtlMs = Math.max(5000, deps.config.RISK_JOB_INTERVAL_MS);

  const locked = await acquireRiskLock(
    deps.redis,
    lockToken,
    lockTtlMs,
    deps.logger,
  );
  if (!locked) {
    return {
      skipped: true,
      failedCount: 0,
      warnedCount: 0,
      redirectedCount: 0,
    };
  }

  let failedCount = 0;
  let warnedCount = 0;
  let redirectedCount = 0;

  try {
    // Pass 1: READY orders past holdUntil -> FAILED_PICKUP
    const expiredReady = await deps.prisma.order.findMany({
      where: {
        status: "READY",
        holdUntil: { lt: now },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true },
    });

    for (const ord of expiredReady) {
      try {
        await withTransactionAndEvents(
          {
            prisma: deps.prisma,
            logger: deps.logger,
            eventBus,
          },
          async (tx, afterCommit) => {
            await applyTransition(
              tx,
              { id: ord.id, status: ord.status },
              "flag_failed",
              { now, afterCommit, idGen },
            );
          },
        );
        failedCount++;
      } catch (err) {
        deps.logger.warn(
          { orderId: ord.id, err },
          "Skipped flag_failed due to concurrent transition",
        );
      }
    }

    if (!scoringEnabled) {
      await deps.redis
        .set("risk:lastrun", now.toISOString())
        .catch(() => undefined);

      return {
        skipped: false,
        failedCount,
        warnedCount: 0,
        redirectedCount: 0,
      };
    }

    // Pass 2: Evaluate remaining READY orders
    const readyOrders = await deps.prisma.order.findMany({
      where: { status: "READY" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: {
        hub: true,
        slot: true,
        riskEvents: {
          orderBy: [{ at: "desc" }, { id: "desc" }],
          take: 1,
        },
      },
    });

    const allSlots =
      readyOrders.length > 0
        ? await deps.prisma.slot.findMany({
            where: { endsAt: { gt: now } },
            include: { hub: true },
            orderBy: [{ startsAt: "asc" }, { id: "asc" }],
          })
        : [];

    const candidateSlots: RedirectCandidateSlot[] = allSlots.map((s) => ({
      hubId: s.hubId,
      hubName: s.hub.name,
      lat: s.hub.lat,
      lng: s.hub.lng,
      slotId: s.id,
      startsAt: s.startsAt,
      endsAt: s.endsAt,
      capacity: s.capacity,
    }));

    const priorStatsByStudent = new Map<
      string,
      { total: number; failed: number }
    >();
    if (readyOrders.length > 0) {
      const studentIds = Array.from(
        new Set(readyOrders.map((o) => o.studentId)),
      );
      const historyRows = await deps.prisma.order.groupBy({
        by: ["studentId", "status"],
        where: {
          studentId: { in: studentIds },
          status: { in: ["PICKED_UP", "CANCELLED", "FAILED_PICKUP"] },
        },
        _count: { _all: true },
      });
      for (const row of historyRows) {
        const entry = priorStatsByStudent.get(row.studentId) ?? {
          total: 0,
          failed: 0,
        };
        entry.total += row._count._all;
        if (row.status === "FAILED_PICKUP") {
          entry.failed += row._count._all;
        }
        priorStatsByStudent.set(row.studentId, entry);
      }
    }

    const slotBookedCache = new Map<string, number>();

    for (const order of readyOrders) {
      const history = priorStatsByStudent.get(order.studentId);
      const priorOrders = history?.total ?? 0;
      const priorFailedPickups = history?.failed ?? 0;

      let slotBooked = slotBookedCache.get(order.slotId);
      if (slotBooked === undefined) {
        try {
          await ensureSlotCounter(deps.redis, deps.prisma, order.slotId);
          const raw = await deps.redis.get(slotBookedKey(order.slotId));
          slotBooked = Math.max(0, Number(raw ?? "0"));
        } catch {
          slotBooked = await deps.prisma.order.count({
            where: {
              slotId: order.slotId,
              status: { in: [...CAPACITY_STATUSES] },
            },
          });
        }
        slotBookedCache.set(order.slotId, slotBooked);
      }

      const { risk, factors } = scoreRisk(
        {
          now,
          readyAt: order.readyAt,
          slotStartsAt: order.slot.startsAt,
          priorOrders,
          priorFailedPickups,
          slotBooked,
          slotCapacity: order.slot.capacity,
        },
        params,
      );

      if (risk < params.T_WARN) {
        continue;
      }

      const maxHoldUntil = new Date(
        order.slot.endsAt.getTime() + deps.config.MAX_HOLD_MINUTES * 60_000,
      );

      let qualifyingGroupmateOrderId: string | null = null;
      if (risk < params.T_REDIRECT && order.groupId) {
        const mate = await deps.prisma.order.findFirst({
          where: {
            groupId: order.groupId,
            id: { not: order.id },
            status: "PICKED_UP",
            groupMember: { optedIn: true },
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true },
        });
        qualifyingGroupmateOrderId = mate?.id ?? null;
      }

      const redirectCandidates =
        risk >= params.T_REDIRECT
          ? pickRedirectTargets({
              currentHub: {
                id: order.hub.id,
                lat: order.hub.lat,
                lng: order.hub.lng,
              },
              candidates: candidateSlots,
              now,
              lookaheadMinutes: params.REDIRECT_LOOKAHEAD_MINUTES,
            })
          : [];

      const primaryAction = chooseAction(
        {
          risk,
          holdUntil: order.holdUntil,
          maxHoldUntil,
          qualifyingGroupmateOrderId,
          redirectTarget: redirectCandidates[0] ?? null,
        },
        params,
      );

      const latestRisk = order.riskEvents[0];
      const cooldownMs = params.RISK_COOLDOWN_MINUTES * 60_000;
      const inCooldown = (actionType: string): boolean =>
        latestRisk !== undefined &&
        latestRisk.action === actionType &&
        now.getTime() - latestRisk.at.getTime() < cooldownMs;

      if (inCooldown(primaryAction.type)) {
        continue;
      }

      const riskBand: RiskBand =
        risk >= params.T_REDIRECT ? "REDIRECT" : "WARN";
      const latenessBucket = toLatenessBucket(factors.latenessMinutes);

      if (primaryAction.type === "MOVE_TO_NEAREST_HUB") {
        const draft = await drafter.draft({
          action: "MOVE_TO_NEAREST_HUB",
          riskBand,
          latenessBucket,
          targetHubName: primaryAction.target.hubName,
        });
        const redirectResult = await redirectOrder(
          {
            prisma: deps.prisma,
            redis: deps.redis,
            config: deps.config,
            clock: { now: () => now },
            logger: deps.logger,
            eventBus,
            idGen,
          },
          {
            orderId: order.id,
            candidates: redirectCandidates,
            score: risk,
            factors,
            message: draft.message,
          },
        );

        if (redirectResult.outcome === "REDIRECTED") {
          slotBookedCache.delete(order.slotId);
          slotBookedCache.delete(redirectResult.target.slotId);
          redirectedCount++;
          continue;
        }
        if (
          redirectResult.outcome === "SKIPPED_STATE_CHANGED" ||
          redirectResult.outcome === "REDIS_UNAVAILABLE"
        ) {
          continue;
        }

        // NO_CAPACITY fallback per Scope C
        const fallbackAction = chooseAction(
          {
            risk,
            holdUntil: order.holdUntil,
            maxHoldUntil,
            qualifyingGroupmateOrderId: null,
            redirectTarget: null,
          },
          params,
        );
        if (inCooldown(fallbackAction.type)) {
          continue;
        }
        if (fallbackAction.type === "EXTEND_HOLD") {
          const nextHold = new Date(
            Math.min(
              maxHoldUntil.getTime(),
              order.holdUntil.getTime() + fallbackAction.minutes * 60_000,
            ),
          );
          const fbDraft = await drafter.draft({
            action: "EXTEND_HOLD",
            riskBand,
            latenessBucket,
          });
          const updated = await deps.prisma.$transaction(async (tx) => {
            const cas = await tx.order.updateMany({
              where: { id: order.id, status: "READY" },
              data: { holdUntil: nextHold },
            });
            if (cas.count === 0) return false;
            await tx.riskEvent.create({
              data: {
                id: `re-${idGen.next()}`,
                orderId: order.id,
                score: risk,
                factors,
                action: "EXTEND_HOLD",
                at: now,
              },
            });
            return true;
          });
          if (updated) {
            warnedCount++;
            await safePublishRiskRedirect(eventBus, deps.logger, {
              orderId: order.id,
              action: "EXTEND_HOLD",
              message: fbDraft.message,
            });
          }
        } else {
          await deps.prisma.riskEvent.create({
            data: {
              id: `re-${idGen.next()}`,
              orderId: order.id,
              score: risk,
              factors,
              action: "NO_ACTION",
              at: now,
            },
          });
        }
        continue;
      }

      if (primaryAction.type === "EXTEND_HOLD") {
        const nextHold = new Date(
          Math.min(
            maxHoldUntil.getTime(),
            order.holdUntil.getTime() + primaryAction.minutes * 60_000,
          ),
        );
        const draft = await drafter.draft({
          action: "EXTEND_HOLD",
          riskBand,
          latenessBucket,
        });
        const updated = await deps.prisma.$transaction(async (tx) => {
          const cas = await tx.order.updateMany({
            where: { id: order.id, status: "READY" },
            data: { holdUntil: nextHold },
          });
          if (cas.count === 0) return false;
          await tx.riskEvent.create({
            data: {
              id: `re-${idGen.next()}`,
              orderId: order.id,
              score: risk,
              factors,
              action: "EXTEND_HOLD",
              at: now,
            },
          });
          return true;
        });
        if (updated) {
          warnedCount++;
          await safePublishRiskRedirect(eventBus, deps.logger, {
            orderId: order.id,
            action: "EXTEND_HOLD",
            message: draft.message,
          });
          await eventBus.flush?.(deps.logger);
        }
        continue;
      }

      if (primaryAction.type === "NOTIFY_GROUP_MEMBER") {
        const draft = await drafter.draft({
          action: "NOTIFY_GROUP_MEMBER",
          riskBand,
          latenessBucket,
        });
        await deps.prisma.riskEvent.create({
          data: {
            id: `re-${idGen.next()}`,
            orderId: order.id,
            score: risk,
            factors,
            action: "NOTIFY_GROUP_MEMBER",
            at: now,
          },
        });
        warnedCount++;
        await safePublishRiskRedirect(eventBus, deps.logger, {
          orderId: primaryAction.orderId,
          action: "NOTIFY_GROUP_MEMBER",
          message: draft.message,
        });
        await eventBus.flush?.(deps.logger);
        continue;
      }

      // NO_ACTION at >= T_REDIRECT when no capacity and already at hold cap
      await deps.prisma.riskEvent.create({
        data: {
          id: `re-${idGen.next()}`,
          orderId: order.id,
          score: risk,
          factors,
          action: "NO_ACTION",
          at: now,
        },
      });
    }

    await deps.redis
      .set("risk:lastrun", now.toISOString())
      .catch(() => undefined);

    return {
      skipped: false,
      failedCount,
      warnedCount,
      redirectedCount,
    };
  } finally {
    await releaseRiskLock(deps.redis, lockToken, deps.logger);
  }
}

export function startRiskInterval(deps: {
  prisma: PrismaClient;
  redis: CampusRedis;
  config: AppConfig;
  clock: Clock;
  logger: Logger;
  eventBus?: EventBus;
  drafter?: RiskMessageDrafter;
}): () => void {
  const timer = setInterval(() => {
    void runRiskTick(deps).catch((err: unknown) => {
      deps.logger.error({ err }, "Unhandled error in risk tick interval");
    });
  }, deps.config.RISK_JOB_INTERVAL_MS);

  return () => {
    clearInterval(timer);
  };
}

const LAZY_TICK_GATE_KEY = "risk:tick:lazy:gate";
const VERCEL_CONTEXT_SYMBOL = Symbol.for("@vercel/request-context");
const LAZY_TICK_TIMEBOX_MS = 2000;

function getPlatformWaitUntil(): ((p: Promise<unknown>) => void) | undefined {
  const holder = (
    globalThis as Record<
      symbol,
      { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined }
    >
  )[VERCEL_CONTEXT_SYMBOL];
  const ctx = holder?.get?.();
  return typeof ctx?.waitUntil === "function" ? ctx.waitUntil : undefined;
}

export async function maybeTick(deps: {
  prisma: PrismaClient;
  redis: CampusRedis;
  config: AppConfig;
  clock: Clock;
  logger: Logger;
  eventBus?: EventBus;
  drafter?: RiskMessageDrafter;
}): Promise<RiskTickResult> {
  if (deps.config.RISK_TICK_MODE === "off") {
    return {
      skipped: true,
      failedCount: 0,
      warnedCount: 0,
      redirectedCount: 0,
    };
  }

  let acquired = false;
  try {
    const res = await deps.redis.set(
      LAZY_TICK_GATE_KEY,
      "1",
      "PX",
      deps.config.RISK_JOB_INTERVAL_MS,
      "NX",
    );
    acquired = res === "OK";
  } catch (err) {
    deps.logger.warn({ err }, "Lazy risk tick gate check failed");
    return {
      skipped: true,
      failedCount: 0,
      warnedCount: 0,
      redirectedCount: 0,
    };
  }

  if (!acquired) {
    return {
      skipped: true,
      failedCount: 0,
      warnedCount: 0,
      redirectedCount: 0,
    };
  }

  try {
    return await runRiskTick(deps);
  } catch (err) {
    deps.logger.error({ err }, "Lazy risk tick execution failed");
    return {
      skipped: true,
      failedCount: 0,
      warnedCount: 0,
      redirectedCount: 0,
    };
  }
}

export async function scheduleLazyTickAfterResponse(deps: {
  prisma: PrismaClient;
  redis: CampusRedis;
  config: AppConfig;
  clock: Clock;
  logger: Logger;
  eventBus?: EventBus;
  drafter?: RiskMessageDrafter;
}): Promise<void> {
  if (deps.config.RISK_TICK_MODE !== "lazy") {
    return;
  }

  const work = maybeTick(deps).then(() => undefined);
  const waitUntil = getPlatformWaitUntil();
  if (waitUntil) {
    waitUntil(work);
    return;
  }

  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      setTimeout(resolve, LAZY_TICK_TIMEBOX_MS);
    }),
  ]);
}
