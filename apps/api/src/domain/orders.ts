import {
  DomainError,
  OrderItemSnapshotSchema,
  transition,
  type CreateOrderInput,
  type OrderDto,
  type OrderItemSnapshot,
  type OrderRedirectInfo,
  type OrderStatus,
} from "@campus-drop/shared";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import { z } from "zod";
import type { Clock } from "../clock.js";
import type { AppConfig } from "../config.js";
import type { DemoSession } from "../http/auth.js";
import { type IdGen, uuidIdGen } from "../id-gen.js";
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
import { recordMetric } from "./metrics.js";
import { applyTransition, syncGroupStatusInTx } from "./transitions.js";

export interface OrderServiceDeps {
  prisma: PrismaClient;
  redis: CampusRedis;
  swiggy: SwiggyPort;
  clock: Clock;
  config: AppConfig;
  logger: Logger;
  eventBus?: EventBus;
  idGen?: IdGen;
}

const MAX_DISTINCT_ITEMS = 8;
const MAX_TOTAL_QTY = 20;
const ItemsSnapshotArraySchema = z.array(OrderItemSnapshotSchema);

export type OrderReadClient = PrismaClient | Prisma.TransactionClient;

export interface OrderRowLike {
  id: string;
  studentId: string;
  hubId: string;
  slotId: string;
  groupId: string | null;
  pickupMode: "HUB" | "DOOR";
  status: OrderStatus;
  swiggyOrderRef: string;
  restaurantId: string | null;
  itemsSnapshot: Prisma.JsonValue | null;
  totalMinor: number | null;
  holdUntil: Date;
  createdAt: Date;
  readyAt: Date | null;
  pickedUpAt: Date | null;
}

export function toOrderDto(
  row: OrderRowLike,
  resolved: {
    restaurantName?: string | null;
    hubName: string;
    slotStartsAt: Date;
    slotEndsAt: Date;
    redirect: OrderRedirectInfo | null;
  },
): OrderDto {
  const items =
    row.itemsSnapshot !== null
      ? ItemsSnapshotArraySchema.parse(row.itemsSnapshot)
      : [];
  const restaurantName =
    resolved.restaurantName !== undefined ? resolved.restaurantName : null;

  return {
    id: row.id,
    studentId: row.studentId,
    hubId: row.hubId,
    hubName: resolved.hubName,
    slotId: row.slotId,
    slotStartsAt: resolved.slotStartsAt.toISOString(),
    slotEndsAt: resolved.slotEndsAt.toISOString(),
    groupId: row.groupId,
    pickupMode: row.pickupMode,
    status: row.status,
    swiggyOrderRef: row.swiggyOrderRef,
    restaurantId: row.restaurantId,
    restaurantName,
    items,
    totalMinor: row.totalMinor,
    redirect: resolved.redirect,
    holdUntil: row.holdUntil.toISOString(),
    createdAt: row.createdAt.toISOString(),
    readyAt: row.readyAt ? row.readyAt.toISOString() : null,
    pickedUpAt: row.pickedUpAt ? row.pickedUpAt.toISOString() : null,
  };
}

export async function buildOrderDtos(
  db: OrderReadClient,
  rows: readonly OrderRowLike[],
  swiggy?: SwiggyPort,
): Promise<OrderDto[]> {
  if (rows.length === 0) {
    return [];
  }
  const orderIds = rows.map((r) => r.id);
  const [names, redirectRows] = await Promise.all([
    resolveRestaurantNameMap(swiggy),
    db.redirect.findMany({
      where: { orderId: { in: orderIds } },
      orderBy: [{ at: "desc" }, { id: "desc" }],
    }),
  ]);

  const latestRedirectByOrder = new Map<
    string,
    (typeof redirectRows)[number]
  >();
  for (const r of redirectRows) {
    if (!latestRedirectByOrder.has(r.orderId)) {
      latestRedirectByOrder.set(r.orderId, r);
    }
  }

  const hubIds = new Set<string>();
  const slotIds = new Set<string>();
  for (const row of rows) {
    hubIds.add(row.hubId);
    slotIds.add(row.slotId);
    const redir = latestRedirectByOrder.get(row.id);
    if (redir) {
      hubIds.add(redir.fromHubId);
      hubIds.add(redir.toHubId);
      slotIds.add(redir.fromSlotId);
      slotIds.add(redir.toSlotId);
    }
  }

  const [hubs, slots] = await Promise.all([
    db.hub.findMany({
      where: { id: { in: Array.from(hubIds) } },
      select: { id: true, name: true },
    }),
    db.slot.findMany({
      where: { id: { in: Array.from(slotIds) } },
      select: { id: true, startsAt: true, endsAt: true },
    }),
  ]);

  const hubMap = new Map(hubs.map((h) => [h.id, h.name]));
  const slotMap = new Map(slots.map((s) => [s.id, s]));

  return rows.map((row) => {
    const slot = slotMap.get(row.slotId);
    if (!slot) {
      throw new DomainError(
        "SLOT_NOT_FOUND",
        `Slot "${row.slotId}" not found for order "${row.id}"`,
      );
    }
    const redir = latestRedirectByOrder.get(row.id);
    const redirectInfo: OrderRedirectInfo | null = redir
      ? {
          fromHubName: hubMap.get(redir.fromHubId) ?? redir.fromHubId,
          fromSlotStartsAt: (
            slotMap.get(redir.fromSlotId)?.startsAt ?? slot.startsAt
          ).toISOString(),
          toHubName: hubMap.get(redir.toHubId) ?? redir.toHubId,
          toSlotStartsAt: (
            slotMap.get(redir.toSlotId)?.startsAt ?? slot.startsAt
          ).toISOString(),
          at: redir.at.toISOString(),
        }
      : null;

    return toOrderDto(row, {
      restaurantName: row.restaurantId
        ? (names.get(row.restaurantId) ?? null)
        : null,
      hubName: hubMap.get(row.hubId) ?? row.hubId,
      slotStartsAt: slot.startsAt,
      slotEndsAt: slot.endsAt,
      redirect: redirectInfo,
    });
  });
}

export async function buildOrderDto(
  db: OrderReadClient,
  row: OrderRowLike,
  swiggy?: SwiggyPort,
): Promise<OrderDto> {
  const [dto] = await buildOrderDtos(db, [row], swiggy);
  if (!dto) {
    throw new DomainError("ORDER_NOT_FOUND", `Order "${row.id}" not found`);
  }
  return dto;
}

async function resolveRestaurantNameMap(
  swiggy?: SwiggyPort,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!swiggy) {
    return map;
  }
  try {
    const restaurants = await swiggy.listRestaurants();
    for (const r of restaurants) {
      map.set(r.id, r.name);
    }
  } catch {
    // Graceful fallback if catalog listing is disabled/injected to fail during read
  }
  return map;
}

function buildValidatedSnapshot(
  rawItems: NonNullable<CreateOrderInput["items"]>,
  menuItems: ReadonlyArray<{
    id: string;
    name: string;
    priceMinor: number;
    veg: boolean;
  }>,
  restaurantId: string,
): { itemsSnapshot: OrderItemSnapshot[]; totalMinor: number } {
  if (rawItems.length === 0) {
    throw new DomainError(
      "INVALID_ITEMS",
      "Order items list cannot be empty when items field is provided",
    );
  }

  const byId = new Map(menuItems.map((item) => [item.id, item]));
  const aggregatedQty = new Map<string, number>();
  const orderedIds: string[] = [];
  let totalQty = 0;

  for (const entry of rawItems) {
    if (!Number.isInteger(entry.qty) || entry.qty < 1 || entry.qty > 10) {
      throw new DomainError(
        "INVALID_ITEMS",
        `Item "${entry.itemId}" qty must be an integer between 1 and 10`,
      );
    }
    if (!byId.has(entry.itemId)) {
      throw new DomainError(
        "INVALID_ITEMS",
        `Item "${entry.itemId}" is not available at restaurant "${restaurantId}"`,
      );
    }
    const prev = aggregatedQty.get(entry.itemId) ?? 0;
    const nextQty = prev + entry.qty;
    if (nextQty > 10) {
      throw new DomainError(
        "INVALID_ITEMS",
        `Item "${entry.itemId}" total qty cannot exceed 10`,
      );
    }
    if (!aggregatedQty.has(entry.itemId)) {
      orderedIds.push(entry.itemId);
    }
    aggregatedQty.set(entry.itemId, nextQty);
    totalQty += entry.qty;
  }

  if (orderedIds.length > MAX_DISTINCT_ITEMS) {
    throw new DomainError(
      "INVALID_ITEMS",
      `At most ${MAX_DISTINCT_ITEMS} distinct items are allowed per order`,
    );
  }
  if (totalQty > MAX_TOTAL_QTY) {
    throw new DomainError(
      "INVALID_ITEMS",
      `Total item quantity cannot exceed ${MAX_TOTAL_QTY}`,
    );
  }

  const itemsSnapshot: OrderItemSnapshot[] = [];
  let totalMinor = 0;
  for (const itemId of orderedIds) {
    const catalogItem = byId.get(itemId)!;
    const qty = aggregatedQty.get(itemId)!;
    itemsSnapshot.push({
      itemId: catalogItem.id,
      name: catalogItem.name,
      priceMinor: catalogItem.priceMinor,
      qty,
      veg: catalogItem.veg,
    });
    totalMinor += catalogItem.priceMinor * qty;
  }

  return { itemsSnapshot, totalMinor };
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

  if (input.items !== undefined && input.restaurantId === undefined) {
    throw new DomainError(
      "INVALID_ITEMS",
      "restaurantId is required when items are specified",
    );
  }

  let resolvedRestaurantName: string | null = null;
  let storedRestaurantId: string | null = input.restaurantId ?? null;
  let itemsSnapshot: OrderItemSnapshot[] | undefined;
  let totalMinor: number | undefined;

  if (input.restaurantId !== undefined) {
    const restaurant = await deps.swiggy.getRestaurant(input.restaurantId);
    resolvedRestaurantName = restaurant.name;
    storedRestaurantId = restaurant.id;
    if (input.items !== undefined) {
      const validated = buildValidatedSnapshot(
        input.items,
        restaurant.items,
        restaurant.id,
      );
      itemsSnapshot = validated.itemsSnapshot;
      totalMinor = validated.totalMinor;
    }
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

  const idGen = deps.idGen ?? uuidIdGen;
  const orderId = `ord-${idGen.next()}`;
  const swiggyRestaurantId = storedRestaurantId ?? "rest-1";
  try {
    const swiggyResult = await deps.swiggy.placeOrder({
      studentId,
      restaurantId: swiggyRestaurantId,
      hubId: hub.id,
      slotId: slot.id,
      ...(itemsSnapshot !== undefined ? { items: itemsSnapshot } : {}),
      ...(totalMinor !== undefined ? { totalMinor } : {}),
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
        const candidateGroupId = `grp-${idGen.next()}`;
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
            restaurantId: storedRestaurantId,
            ...(itemsSnapshot !== undefined
              ? {
                  itemsSnapshot:
                    itemsSnapshot as unknown as Prisma.InputJsonValue,
                }
              : {}),
            ...(totalMinor !== undefined ? { totalMinor } : {}),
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

        await recordMetric(
          tx,
          {
            type: "order_created",
            orderId,
            dedupeKey: `order_created:${orderId}`,
            at: now,
          },
          idGen,
        );

        await recordMetric(
          tx,
          {
            type: "slot_booked",
            orderId,
            dedupeKey: `slot_booked:${orderId}`,
            at: now,
          },
          idGen,
        );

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

    return toOrderDto(order, {
      restaurantName: resolvedRestaurantName,
      hubName: hub.name,
      slotStartsAt: slot.startsAt,
      slotEndsAt: slot.endsAt,
      redirect: null,
    });
  } catch (err) {
    try {
      await decrSlotCounter(deps.redis, slot.id);
    } catch (compErr) {
      const at = deps.clock.now();
      deps.logger.error(
        { slotId: slot.id, orderId, err: compErr },
        "Slot counter compensation failed",
      );
      await recordMetric(
        deps.prisma,
        {
          type: "counter_compensation_failed",
          at,
        },
        idGen,
      ).catch(() => undefined);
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
  const idGen = deps.idGen ?? uuidIdGen;
  const { updated, outcome } = await deps.prisma.$transaction(async (tx) => {
    const transOutcome = await applyTransition(
      tx,
      { id: existing.id, status: existing.status },
      "cancel",
      { now, idGen },
    );

    await recordMetric(
      tx,
      {
        type: "order_cancelled",
        orderId: existing.id,
        dedupeKey: `order_cancelled:${existing.id}`,
        at: now,
      },
      idGen,
    );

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

  return buildOrderDto(deps.prisma, updated, deps.swiggy);
}

export async function listOrdersForStudent(
  prisma: PrismaClient,
  studentId: string,
  swiggy?: SwiggyPort,
): Promise<OrderDto[]> {
  const rows = await prisma.order.findMany({
    where: { studentId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return buildOrderDtos(prisma, rows, swiggy);
}

export async function getOrderForSession(
  prisma: PrismaClient,
  orderId: string,
  session: DemoSession,
  swiggy?: SwiggyPort,
): Promise<OrderDto> {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) {
    throw new DomainError("ORDER_NOT_FOUND", `Order "${orderId}" not found`);
  }
  if (session.role === "student" && order.studentId !== session.studentId) {
    throw new DomainError("ORDER_NOT_FOUND", `Order "${orderId}" not found`);
  }
  return buildOrderDto(prisma, order, swiggy);
}
