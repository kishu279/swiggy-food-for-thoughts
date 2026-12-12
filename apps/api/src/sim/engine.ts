import { DomainError } from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import { SimClock } from "../clock.js";
import { parseConfig, type AppConfig } from "../config.js";
import { assignSlotBatch } from "../dispatch/batch.js";
import { joinGroup } from "../domain/groups.js";
import { markOrderReady } from "../domain/hub.js";
import { getMetricsSummary } from "../domain/metrics.js";
import { createOrder } from "../domain/orders.js";
import { arriveAtHubForGroup } from "../domain/rider.js";
import { reconcileSlotCounters } from "../domain/slots.js";
import {
  applyTransition,
  withTransactionAndEvents,
} from "../domain/transitions.js";
import { createSeededIdGen } from "../id-gen.js";
import { type CampusRedis } from "../redis/client.js";
import type { RiskParams } from "../risk/params.js";
import { haversineKm } from "../risk/redirect.js";
import { runRiskTick } from "../risk/tick.js";
import { MockSwiggyAdapter } from "../swiggy/mock.js";
import { assertSimInvariants } from "./invariants.js";
import { SIM_MODEL, type SimModelSpec } from "./model.js";
import {
  SIM_BASE_EPOCH_MS,
  type SimOrder,
  type SimSlot,
  type SimWorld,
} from "./world.js";

export interface SimIsolationInput {
  databaseUrl: string;
  redisUrl: string;
  forbiddenRedisIndexes: readonly number[];
}

export function extractPostgresDbName(databaseUrl: string): string {
  const parsed = new URL(databaseUrl);
  return parsed.pathname.replace(/^\//, "");
}

export function extractRedisDbIndex(redisUrl: string): number {
  const parsed = new URL(redisUrl);
  const raw = parsed.pathname.replace(/^\//, "");
  const index = raw === "" ? 0 : Number(raw);
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Invalid Redis logical DB index in "${redisUrl}"`);
  }
  return index;
}

export function assertSimIsolation(input: SimIsolationInput): {
  dbName: string;
  redisDbIndex: number;
} {
  const dbName = extractPostgresDbName(input.databaseUrl);
  if (!dbName.endsWith("_sim")) {
    throw new Error(
      `Refusing simulation on database "${dbName}": SIM_DATABASE_URL database name must end with "_sim"`,
    );
  }
  const redisDbIndex = extractRedisDbIndex(input.redisUrl);
  if (input.forbiddenRedisIndexes.includes(redisDbIndex)) {
    throw new Error(
      `Refusing simulation on Redis DB index ${redisDbIndex}: conflicts with dev/test/e2e index (${input.forbiddenRedisIndexes.join(", ")})`,
    );
  }
  return { dbName, redisDbIndex };
}

export function makeSimAppConfig(
  databaseUrl: string,
  redisUrl: string,
): AppConfig {
  return parseConfig({
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    COOKIE_SECRET: "sim-cookie-secret-at-least-32-characters-long",
    WEB_ORIGIN: "http://localhost:5173",
    QR_SECRET: "sim-qr-secret-at-least-32-characters-long",
    QR_GRACE_MINUTES: "15",
    HOLD_MINUTES: "15",
    MAX_HOLD_MINUTES: "30",
    SWIGGY_ADAPTER: "mock",
    AI_REDIRECT_ENABLED: "false",
    AI_TIMEOUT_MS: "2000",
    RISK_JOB_INTERVAL_MS: "30000",
    DEMO_CONTROLS: "false",
  });
}

export interface DbScenarioMetrics {
  kind: "DOMAIN";
  orders_attempted: number;
  lost_orders: number;
  created: number;
  picked_up: number;
  failed_pickup: number;
  cancelled: number;
  failedRate: number;
  redirects: number;
  redirect_saved: number;
  extend_hold_saves: number;
  false_redirects: number;
  false_redirect_share: number;
  redirectRate: number;
  drops: number;
  redirect_extra_drops: number;
  b: number;
  avgRiderWaitSeconds: number;
  door_equivalent_stops: number;
  perDayFailedRate: number[];
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function minToDate(baseEpochMs: number, min: number): Date {
  return new Date(baseEpochMs + min * 60_000);
}

interface TrackedOrder {
  orderId: string;
  day: number;
  originalHoldUntilMs: number;
  origLatentArrivalMs: number;
  effectiveArrivalMs: number;
  noShow: boolean;
  delayMinutes: number;
  followDraw: number;
  origHubLat: number;
  origHubLng: number;
  origSlotStartMs: number;
}

async function resetSimDatabaseAndRedis(
  prisma: PrismaClient,
  redis: CampusRedis,
  world: SimWorld,
): Promise<void> {
  await prisma.metricEvent.deleteMany();
  await prisma.feedback.deleteMany();
  await prisma.redirect.deleteMany();
  await prisma.riskEvent.deleteMany();
  await prisma.pickupToken.deleteMany();
  await prisma.groupMember.deleteMany();
  await prisma.order.deleteMany();
  await prisma.group.deleteMany();
  await prisma.slot.deleteMany();
  await prisma.hub.deleteMany();
  await prisma.campus.deleteMany();

  await prisma.campus.create({
    data: { id: "campus-1", name: "Demo Tech Campus" },
  });
  await prisma.hub.createMany({
    data: world.hubs.map((h) => ({
      id: h.id,
      campusId: "campus-1",
      name: h.name,
      lat: h.lat,
      lng: h.lng,
      capacityPerSlot: h.capacityPerSlot,
    })),
  });
  await prisma.slot.createMany({
    data: world.slots.map((s) => ({
      id: s.id,
      hubId: s.hubId,
      startsAt: s.startsAt,
      endsAt: s.endsAt,
      capacity: s.capacity,
    })),
  });

  await redis.flushdb();
  await reconcileSlotCounters(redis, prisma);
}

export interface RunDbScenarioInput {
  prisma: PrismaClient;
  redis: CampusRedis;
  config: AppConfig;
  logger: Logger;
  world: SimWorld;
  scoring: boolean;
  riskParams?: RiskParams;
  model?: SimModelSpec;
}

export async function runDbScenario(
  input: RunDbScenarioInput,
): Promise<DbScenarioMetrics> {
  const model = input.model ?? SIM_MODEL;
  const { prisma, redis, config, logger, world } = input;
  await resetSimDatabaseAndRedis(prisma, redis, world);

  const swiggy = new MockSwiggyAdapter();
  const idGen = createSeededIdGen(world.seed);
  const clock = new SimClock(new Date(world.baseEpochMs));

  const hubMap = new Map(world.hubs.map((h) => [h.id, h]));
  const slotById = new Map(world.slots.map((s) => [s.id, s]));
  const slotByKey = new Map<string, SimSlot>();
  const slotsByHubDay = new Map<string, SimSlot[]>();

  for (const s of world.slots) {
    slotByKey.set(`${s.day}:${s.hubId}:${s.indexInDay}`, s);
    const key = `${s.day}:${s.hubId}`;
    const list = slotsByHubDay.get(key) ?? [];
    list.push(s);
    slotsByHubDay.set(key, list);
  }
  for (const list of slotsByHubDay.values()) {
    list.sort((a, b) => a.startMin - b.startMin);
  }

  // Event schedules keyed by minute
  const ordersByPlacedMin = new Map<number, SimOrder[]>();
  for (const ord of world.orders) {
    const list = ordersByPlacedMin.get(ord.placedAtMin) ?? [];
    list.push(ord);
    ordersByPlacedMin.set(ord.placedAtMin, list);
  }

  const slotsByAssignMin = new Map<number, SimSlot[]>();
  const slotsByStartMin = new Map<number, SimSlot[]>();
  const slotsByReadyMin = new Map<number, SimSlot[]>();

  for (const slot of world.slots) {
    const assignMin = slot.startMin - model.assignLeadMin.value;
    const assignList = slotsByAssignMin.get(assignMin) ?? [];
    assignList.push(slot);
    slotsByAssignMin.set(assignMin, assignList);

    const startList = slotsByStartMin.get(slot.startMin) ?? [];
    startList.push(slot);
    slotsByStartMin.set(slot.startMin, startList);

    const readyMin = slot.startMin + model.readyDelayMin.value;
    const readyList = slotsByReadyMin.get(readyMin) ?? [];
    readyList.push(slot);
    slotsByReadyMin.set(readyMin, readyList);
  }

  const allScheduledMins = Array.from(
    new Set([
      ...ordersByPlacedMin.keys(),
      ...slotsByAssignMin.keys(),
      ...slotsByStartMin.keys(),
      ...slotsByReadyMin.keys(),
    ]),
  ).sort((a, b) => a - b);

  let nextSchedPtr = 0;

  const trackedByOrderId = new Map<string, TrackedOrder>();
  const pendingRedirectsProcessed = new Set<string>();
  const redirectArriveByMin = new Map<
    number,
    Array<{ groupId: string; riderId: string; targetSlotId: string }>
  >();
  const redirectReadyByMin = new Map<number, string[]>();

  let lostOrders = 0;
  let drops = 0;
  let redirectExtraDrops = 0;
  let scheduledRedirectActions = 0;

  const pFollowEffective = Math.min(
    1,
    model.pFollowRedirect.value * world.pFollowMultiplier,
  );
  const maxDayDrainMin = world.days * 1440 + 240;

  let currentMin = allScheduledMins[0] ?? 0;

  while (currentMin <= maxDayDrainMin) {
    const simNow = minToDate(world.baseEpochMs, currentMin);
    clock.set(simNow);

    // 1. Place due orders
    const dueOrders = ordersByPlacedMin.get(currentMin);
    if (dueOrders && dueOrders.length > 0) {
      for (const wo of dueOrders) {
        const daySlots = slotsByHubDay.get(`${wo.day}:${wo.hubId}`) ?? [];
        const baseSlotIdx = daySlots.findIndex(
          (s) => s.indexInDay === wo.slotIndexInDay,
        );
        const maxAttempt = Math.min(
          daySlots.length - 1,
          baseSlotIdx + model.slotRetryCount.value,
        );
        let placedDto = null;
        let chosenSlot: SimSlot | null = null;

        if (baseSlotIdx >= 0) {
          for (let attempt = baseSlotIdx; attempt <= maxAttempt; attempt++) {
            const candidateSlot = daySlots[attempt]!;
            try {
              placedDto = await createOrder(
                { prisma, redis, swiggy, clock, config, logger, idGen },
                {
                  hubId: wo.hubId,
                  slotId: candidateSlot.id,
                  pickupMode: "HUB",
                },
                wo.studentId,
              );
              chosenSlot = candidateSlot;
              break;
            } catch (err) {
              if (err instanceof DomainError && err.code === "SLOT_FULL") {
                continue;
              }
              throw err;
            }
          }
        }

        if (!placedDto || !chosenSlot) {
          lostOrders += 1;
          continue;
        }

        if (wo.optedIn && placedDto.groupId) {
          await joinGroup(
            prisma,
            placedDto.groupId,
            placedDto.id,
            wo.studentId,
          );
        }

        const hub = hubMap.get(chosenSlot.hubId)!;
        const origArrivalMs = wo.noShow
          ? Number.POSITIVE_INFINITY
          : chosenSlot.startsAt.getTime() +
            (model.readyDelayMin.value + wo.delayMinutes) * 60_000;

        trackedByOrderId.set(placedDto.id, {
          orderId: placedDto.id,
          day: wo.day,
          originalHoldUntilMs: new Date(placedDto.holdUntil).getTime(),
          origLatentArrivalMs: origArrivalMs,
          effectiveArrivalMs: origArrivalMs,
          noShow: wo.noShow,
          delayMinutes: wo.delayMinutes,
          followDraw: wo.followDraw,
          origHubLat: hub.lat,
          origHubLng: hub.lng,
          origSlotStartMs: chosenSlot.startsAt.getTime(),
        });
      }
    }

    // 2. Dispatch assign at slotStart - ASSIGN_LEAD
    const assignSlots = slotsByAssignMin.get(currentMin);
    if (assignSlots && assignSlots.length > 0) {
      for (const slot of assignSlots) {
        const confirmedCount = await prisma.order.count({
          where: { slotId: slot.id, status: "CONFIRMED" },
        });
        if (confirmedCount > 0) {
          await assignSlotBatch(
            { prisma, clock, logger, idGen },
            slot.id,
            `r-${slot.hubId}-${slot.id}`,
          );
        }
      }
    }

    // 3a. Rider arrive at slotStart
    const startSlots = slotsByStartMin.get(currentMin);
    if (startSlots && startSlots.length > 0) {
      for (const slot of startSlots) {
        const group = await prisma.group.findUnique({
          where: { hubId_slotId: { hubId: slot.hubId, slotId: slot.id } },
          select: { id: true },
        });
        if (!group) continue;
        const res = await arriveAtHubForGroup(
          { prisma, clock, logger, idGen },
          { groupId: group.id, riderId: `r-${slot.hubId}-${slot.id}` },
        );
        if (res.transitioned > 0) {
          drops += 1;
        }
      }
    }

    // 3b. Hub marks AT_HUB orders ready at slotStart + READY_DELAY
    const readySlots = slotsByReadyMin.get(currentMin);
    if (readySlots && readySlots.length > 0) {
      for (const slot of readySlots) {
        const atHubOrders = await prisma.order.findMany({
          where: { slotId: slot.id, status: "AT_HUB" },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true },
        });
        for (const ord of atHubOrders) {
          await markOrderReady(
            { prisma, config, clock, logger, swiggy, idGen },
            ord.id,
          );
        }
      }
    }

    // 5a (pre-scheduled ready for previously redirected orders)
    const dueRedirectReady = redirectReadyByMin.get(currentMin);
    if (dueRedirectReady && dueRedirectReady.length > 0) {
      for (const orderId of dueRedirectReady) {
        const ord = await prisma.order.findUnique({
          where: { id: orderId },
          select: { id: true, status: true },
        });
        if (ord?.status === "AT_HUB") {
          await markOrderReady(
            { prisma, config, clock, logger, swiggy, idGen },
            ord.id,
          );
        }
      }
    }

    // Check active non-terminal order count before deciding whether to run tick
    const nonTerminalCount = await prisma.order.count({
      where: {
        status: {
          in: [
            "CREATED",
            "CONFIRMED",
            "ASSIGNED",
            "AT_HUB",
            "READY",
            "REDIRECTED",
          ],
        },
      },
    });

    if (nonTerminalCount > 0) {
      // 4. Risk tick every simulated minute when active orders exist
      await runRiskTick(
        {
          prisma,
          redis,
          config,
          clock,
          logger,
          idGen,
          ...(input.riskParams ? { params: input.riskParams } : {}),
        },
        simNow,
        { scoring: input.scoring },
      );

      // 5. Handle newly REDIRECTED orders
      if (input.scoring) {
        const redirectedOrders = await prisma.order.findMany({
          where: { status: "REDIRECTED" },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            id: true,
            hubId: true,
            slotId: true,
            groupId: true,
            riderId: true,
          },
        });
        for (const ord of redirectedOrders) {
          if (pendingRedirectsProcessed.has(ord.id)) {
            continue;
          }
          pendingRedirectsProcessed.add(ord.id);
          const tracked = trackedByOrderId.get(ord.id);
          const targetSlot = slotById.get(ord.slotId);
          const targetHub = hubMap.get(ord.hubId);
          if (
            !tracked ||
            !targetSlot ||
            !targetHub ||
            !ord.groupId ||
            !ord.riderId
          ) {
            continue;
          }

          const latestRed = await prisma.redirect.findFirst({
            where: { orderId: ord.id },
            orderBy: [{ at: "desc" }, { id: "desc" }],
            select: { at: true },
          });
          const redirectedAtMs = latestRed?.at.getTime() ?? simNow.getTime();
          const walkKm = haversineKm(
            tracked.origHubLat,
            tracked.origHubLng,
            targetHub.lat,
            targetHub.lng,
          );
          const walkMs =
            ((walkKm * 1000) / model.walkMetersPerMin.value) * 60_000;

          if (!tracked.noShow && tracked.followDraw < pFollowEffective) {
            const rawArrival =
              tracked.origSlotStartMs +
              (model.readyDelayMin.value + tracked.delayMinutes) * 60_000;
            tracked.effectiveArrivalMs =
              Math.max(rawArrival, redirectedAtMs) + walkMs;
          } else {
            tracked.effectiveArrivalMs = Number.POSITIVE_INFINITY;
          }

          const arriveMin = Math.max(currentMin, targetSlot.startMin);
          const list = redirectArriveByMin.get(arriveMin) ?? [];
          list.push({
            groupId: ord.groupId,
            riderId: ord.riderId,
            targetSlotId: ord.slotId,
          });
          redirectArriveByMin.set(arriveMin, list);
          scheduledRedirectActions += 1;
        }
      }

      // Execute redirect rider arrivals scheduled for currentMin
      const dueRedArrivals = redirectArriveByMin.get(currentMin);
      if (dueRedArrivals && dueRedArrivals.length > 0) {
        const seenPair = new Set<string>();
        for (const item of dueRedArrivals) {
          const pairKey = `${item.groupId}::${item.riderId}`;
          if (seenPair.has(pairKey)) continue;
          seenPair.add(pairKey);

          const transitionedOrders = await prisma.order.findMany({
            where: {
              groupId: item.groupId,
              riderId: item.riderId,
              status: "REDIRECTED",
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { id: true },
          });
          const res = await arriveAtHubForGroup(
            { prisma, clock, logger, idGen },
            { groupId: item.groupId, riderId: item.riderId },
          );
          if (res.transitioned > 0) {
            drops += 1;
            redirectExtraDrops += 1;
            const readyAtMin = currentMin + model.readyDelayMin.value;
            const readyIds = redirectReadyByMin.get(readyAtMin) ?? [];
            for (const o of transitionedOrders) {
              readyIds.push(o.id);
            }
            redirectReadyByMin.set(readyAtMin, readyIds);
          }
        }
      }

      // 6. Student arrivals: READY orders with effectiveArrival <= now -> PICKED_UP
      const readyNowOrders = await prisma.order.findMany({
        where: { status: "READY" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, status: true },
      });
      const simNowMs = simNow.getTime();
      for (const ord of readyNowOrders) {
        const tracked = trackedByOrderId.get(ord.id);
        if (!tracked) continue;
        if (tracked.effectiveArrivalMs <= simNowMs) {
          await withTransactionAndEvents(
            { prisma, logger },
            async (tx, afterCommit) => {
              await applyTransition(
                tx,
                { id: ord.id, status: "READY" },
                "pickup",
                { now: simNow, afterCommit, idGen },
              );
            },
          );
        }
      }
    }

    // Advance pointer over past scheduled event minutes
    while (
      nextSchedPtr < allScheduledMins.length &&
      allScheduledMins[nextSchedPtr]! <= currentMin
    ) {
      nextSchedPtr += 1;
    }

    // Check remaining non-terminal orders
    const remainingOpen = await prisma.order.count({
      where: {
        status: {
          in: [
            "CREATED",
            "CONFIRMED",
            "ASSIGNED",
            "AT_HUB",
            "READY",
            "REDIRECTED",
          ],
        },
      },
    });
    const hasPendingRedirect =
      scheduledRedirectActions > 0 &&
      ([...redirectArriveByMin.keys()].some((m) => m > currentMin) ||
        [...redirectReadyByMin.keys()].some((m) => m > currentMin));

    if (remainingOpen === 0 && !hasPendingRedirect) {
      if (nextSchedPtr >= allScheduledMins.length) {
        break;
      }
      currentMin = allScheduledMins[nextSchedPtr]!;
    } else {
      currentMin += 1;
    }
  }

  // Gather final DB counts & summary
  const [finalOrders, redirectRows, extendRiskRows, summary] =
    await Promise.all([
      prisma.order.findMany({
        select: {
          id: true,
          status: true,
          pickedUpAt: true,
        },
      }),
      prisma.redirect.findMany({
        select: { orderId: true },
      }),
      prisma.riskEvent.findMany({
        where: { action: "EXTEND_HOLD" },
        select: { orderId: true },
      }),
      getMetricsSummary(prisma, {}),
    ]);

  const created = finalOrders.length;
  const pickedUp = finalOrders.filter((o) => o.status === "PICKED_UP").length;
  const failedPickup = finalOrders.filter(
    (o) => o.status === "FAILED_PICKUP",
  ).length;
  const cancelled = finalOrders.filter((o) => o.status === "CANCELLED").length;
  const redirects = redirectRows.length;
  const redirectedIds = new Set(redirectRows.map((r) => r.orderId));
  const redirectSaved = finalOrders.filter(
    (o) => o.status === "PICKED_UP" && redirectedIds.has(o.id),
  ).length;

  await assertSimInvariants(prisma, redis, {
    created,
    pickedUp,
    failedPickup,
    cancelled,
    redirects,
    redirectSaved,
  });

  const extendOrderIds = new Set(extendRiskRows.map((r) => r.orderId));
  let extendHoldSaves = 0;
  for (const ord of finalOrders) {
    if (ord.status !== "PICKED_UP" || !extendOrderIds.has(ord.id)) continue;
    const tracked = trackedByOrderId.get(ord.id);
    if (!tracked || !ord.pickedUpAt) continue;
    if (ord.pickedUpAt.getTime() > tracked.originalHoldUntilMs) {
      extendHoldSaves += 1;
    }
  }

  let falseRedirects = 0;
  for (const red of redirectRows) {
    const tracked = trackedByOrderId.get(red.orderId);
    if (!tracked) continue;
    if (tracked.origLatentArrivalMs <= tracked.originalHoldUntilMs) {
      falseRedirects += 1;
    }
  }

  const perDayFailedRate: number[] = [];
  for (let day = 0; day < world.days; day++) {
    let dayPicked = 0;
    let dayFailed = 0;
    for (const ord of finalOrders) {
      const tracked = trackedByOrderId.get(ord.id);
      if (tracked?.day !== day) continue;
      if (ord.status === "PICKED_UP") dayPicked += 1;
      else if (ord.status === "FAILED_PICKUP") dayFailed += 1;
    }
    const denom = dayPicked + dayFailed;
    perDayFailedRate.push(denom > 0 ? round6(dayFailed / denom) : 0);
  }

  const outcomeDenom = pickedUp + failedPickup;
  return {
    kind: "DOMAIN",
    orders_attempted: world.orders.length,
    lost_orders: lostOrders,
    created,
    picked_up: pickedUp,
    failed_pickup: failedPickup,
    cancelled,
    failedRate: outcomeDenom > 0 ? round6(failedPickup / outcomeDenom) : 0,
    redirects,
    redirect_saved: redirectSaved,
    extend_hold_saves: extendHoldSaves,
    false_redirects: falseRedirects,
    false_redirect_share:
      redirects > 0 ? round6(falseRedirects / redirects) : 0,
    redirectRate: created > 0 ? round6(redirects / created) : 0,
    drops,
    redirect_extra_drops: redirectExtraDrops,
    b: drops > 0 ? round6(pickedUp / drops) : 0,
    avgRiderWaitSeconds: round6(summary.avgRiderWaitSeconds ?? 0),
    door_equivalent_stops: summary.doorEquivalentStops,
    perDayFailedRate,
  };
}

export { SIM_BASE_EPOCH_MS };
