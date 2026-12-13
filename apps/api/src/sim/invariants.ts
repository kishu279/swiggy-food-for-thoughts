import {
  CAPACITY_STATUSES,
  METRIC_TYPES,
  type MetricEventType,
  type OrderStatus,
} from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import { getMetricsSummary } from "../domain/metrics.js";
import { slotBookedKey, type CampusRedis } from "../redis/client.js";

const TERMINAL_STATUSES = new Set<OrderStatus>([
  "PICKED_UP",
  "FAILED_PICKUP",
  "CANCELLED",
]);
const METRIC_TYPE_SET = new Set<string>(METRIC_TYPES);
const CAPACITY_STATUS_SET = new Set<string>(CAPACITY_STATUSES);

export interface SimInvariantExpectations {
  created: number;
  pickedUp: number;
  failedPickup: number;
  cancelled: number;
  redirects: number;
  redirectSaved: number;
}

export async function assertSimInvariants(
  prisma: PrismaClient,
  redis: CampusRedis,
  expected: SimInvariantExpectations,
): Promise<void> {
  // 1. Every created order is terminal at the end
  const orders = await prisma.order.findMany({
    select: { id: true, status: true, slotId: true, groupId: true },
  });
  const nonTerminal = orders.filter((o) => !TERMINAL_STATUSES.has(o.status));
  if (nonTerminal.length > 0) {
    throw new Error(
      `Invariant 1 failed: ${nonTerminal.length} non-terminal order(s) remain (example: ${nonTerminal[0]?.id} status=${nonTerminal[0]?.status})`,
    );
  }

  // 2. created = picked_up + failed + cancelled
  const dbCreated = orders.length;
  const dbPickedUp = orders.filter((o) => o.status === "PICKED_UP").length;
  const dbFailed = orders.filter((o) => o.status === "FAILED_PICKUP").length;
  const dbCancelled = orders.filter((o) => o.status === "CANCELLED").length;
  if (
    dbCreated !== dbPickedUp + dbFailed + dbCancelled ||
    dbCreated !== expected.created ||
    dbPickedUp !== expected.pickedUp ||
    dbFailed !== expected.failedPickup ||
    dbCancelled !== expected.cancelled
  ) {
    throw new Error(
      `Invariant 2 failed: created=${dbCreated} vs sum=${dbPickedUp + dbFailed + dbCancelled} (expected=${expected.created}, picked=${dbPickedUp}/${expected.pickedUp}, failed=${dbFailed}/${expected.failedPickup}, cancelled=${dbCancelled}/${expected.cancelled})`,
    );
  }

  // 3 & 6. For every slot, Redis counter == DB count of capacity-holding orders and <= slot.capacity
  const slots = await prisma.slot.findMany({
    select: { id: true, capacity: true },
  });
  const bookedBySlot = new Map<string, number>();
  for (const ord of orders) {
    if (CAPACITY_STATUS_SET.has(ord.status)) {
      bookedBySlot.set(ord.slotId, (bookedBySlot.get(ord.slotId) ?? 0) + 1);
    }
  }
  for (const slot of slots) {
    const dbCount = bookedBySlot.get(slot.id) ?? 0;
    const rawRedis = await redis.get(slotBookedKey(slot.id));
    const redisCount = Number(rawRedis ?? "0");
    if (redisCount !== dbCount) {
      throw new Error(
        `Invariant 3 failed: slot=${slot.id} redis=${redisCount} db=${dbCount}`,
      );
    }
    if (dbCount > slot.capacity || redisCount > slot.capacity) {
      throw new Error(
        `Invariant 6 failed: slot=${slot.id} exceeded capacity=${slot.capacity} (db=${dbCount}, redis=${redisCount})`,
      );
    }
  }

  // 4. Metric counts match DB counts and redirect rules
  const [
    pickupMetric,
    failedMetric,
    redirectRows,
    redirectSavedMetric,
    summary,
  ] = await Promise.all([
    prisma.metricEvent.count({ where: { type: "pickup_success" } }),
    prisma.metricEvent.count({ where: { type: "failed_pickup" } }),
    prisma.redirect.findMany({ select: { orderId: true } }),
    prisma.metricEvent.count({ where: { type: "redirect_saved" } }),
    getMetricsSummary(prisma, {}),
  ]);
  const redirectedOrderIds = new Set(redirectRows.map((r) => r.orderId));
  const dbRedirectSaved = orders.filter(
    (o) => o.status === "PICKED_UP" && redirectedOrderIds.has(o.id),
  ).length;

  if (pickupMetric !== dbPickedUp) {
    throw new Error(
      `Invariant 4 failed: pickup_success metric=${pickupMetric} != picked_up=${dbPickedUp}`,
    );
  }
  if (failedMetric !== dbFailed) {
    throw new Error(
      `Invariant 4 failed: failed_pickup metric=${failedMetric} != failed=${dbFailed}`,
    );
  }
  if (redirectRows.length !== expected.redirects) {
    throw new Error(
      `Invariant 4 failed: Redirect rows=${redirectRows.length} != redirects=${expected.redirects}`,
    );
  }
  if (
    redirectSavedMetric !== dbRedirectSaved ||
    dbRedirectSaved !== expected.redirectSaved
  ) {
    throw new Error(
      `Invariant 4 failed: redirect_saved metric=${redirectSavedMetric} vs dbRedirectSaved=${dbRedirectSaved} vs expected=${expected.redirectSaved}`,
    );
  }

  // 5. Group CLOSED invariant
  const groups = await prisma.group.findMany({
    include: { orders: { select: { status: true } } },
  });
  for (const grp of groups) {
    const allTerminal =
      grp.orders.length > 0 &&
      grp.orders.every((o) => TERMINAL_STATUSES.has(o.status));
    if (grp.status === "CLOSED" && !allTerminal) {
      throw new Error(
        `Invariant 5 failed: group=${grp.id} is CLOSED while non-terminal member(s) exist`,
      );
    }
    if (grp.status !== "CLOSED" && allTerminal) {
      throw new Error(
        `Invariant 5 failed: group=${grp.id} has status=${grp.status} when all ${grp.orders.length} members are terminal`,
      );
    }
  }

  // 7. Real metrics summary function equals direct DB counts
  const grouped = await prisma.metricEvent.groupBy({
    by: ["type"],
    _count: { _all: true },
    _avg: { valueNum: true },
  });
  const directCounts = new Map<string, number>();
  let directAvgWait: number | null = null;
  for (const row of grouped) {
    directCounts.set(row.type, row._count._all);
    if (row.type === "rider_wait_seconds" && row._count._all > 0) {
      directAvgWait = row._avg.valueNum;
    }
  }
  for (const metricType of METRIC_TYPES) {
    const expectedCount = directCounts.get(metricType) ?? 0;
    const summaryCount = summary.counts[metricType as MetricEventType];
    if (summaryCount !== expectedCount) {
      throw new Error(
        `Invariant 7 failed: summary.counts.${metricType}=${summaryCount} != direct=${expectedCount}`,
      );
    }
  }
  const waitDiff =
    summary.avgRiderWaitSeconds === null && directAvgWait === null
      ? 0
      : Math.abs((summary.avgRiderWaitSeconds ?? 0) - (directAvgWait ?? 0));
  if (waitDiff > 1e-9) {
    throw new Error(
      `Invariant 7 failed: summary.avgRiderWaitSeconds=${summary.avgRiderWaitSeconds} != direct=${directAvgWait}`,
    );
  }

  // 8. Every MetricEvent.type is in METRIC_TYPES
  for (const row of grouped) {
    if (!METRIC_TYPE_SET.has(row.type)) {
      throw new Error(
        `Invariant 8 failed: MetricEvent.type="${row.type}" is not in METRIC_TYPES`,
      );
    }
  }
}
