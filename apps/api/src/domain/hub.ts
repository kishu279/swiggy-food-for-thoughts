import { DomainError, type OrderDto } from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { Clock } from "../clock.js";
import type { AppConfig } from "../config.js";
import type { IdGen } from "../id-gen.js";
import { consumePickupTokenInTx, issuePickupTokenInTx } from "../qr/token.js";
import type { SwiggyPort } from "../swiggy/port.js";
import type { EventBus } from "./events.js";
import { buildOrderDto, buildOrderDtos } from "./orders.js";
import { applyTransition, withTransactionAndEvents } from "./transitions.js";

export async function markOrderReady(
  deps: {
    prisma: PrismaClient;
    config: AppConfig;
    clock: Clock;
    logger: Logger;
    eventBus?: EventBus;
    swiggy?: SwiggyPort;
    idGen?: IdGen;
  },
  orderId: string,
): Promise<OrderDto> {
  const now = deps.clock.now();
  return withTransactionAndEvents(
    {
      prisma: deps.prisma,
      logger: deps.logger,
      ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
    },
    async (tx, afterCommit) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { slot: { select: { endsAt: true } } },
      });
      if (!order) {
        throw new DomainError(
          "ORDER_NOT_FOUND",
          `Order "${orderId}" not found`,
        );
      }

      await applyTransition(
        tx,
        { id: order.id, status: order.status },
        "mark_ready",
        { now, afterCommit, ...(deps.idGen ? { idGen: deps.idGen } : {}) },
      );

      await issuePickupTokenInTx(tx, {
        orderId: order.id,
        slotEndsAt: order.slot.endsAt,
        graceMinutes: deps.config.QR_GRACE_MINUTES,
        secret: deps.config.QR_SECRET,
      });

      const updated = await tx.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      return buildOrderDto(tx, updated, deps.swiggy);
    },
  );
}

export async function scanPickupToken(
  deps: {
    prisma: PrismaClient;
    config: AppConfig;
    clock: Clock;
    logger: Logger;
    eventBus?: EventBus;
    swiggy?: SwiggyPort;
    idGen?: IdGen;
  },
  token: string,
): Promise<OrderDto> {
  const now = deps.clock.now();
  return withTransactionAndEvents(
    {
      prisma: deps.prisma,
      logger: deps.logger,
      ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
    },
    async (tx, afterCommit) => {
      const { orderId, status } = await consumePickupTokenInTx(tx, {
        token,
        secret: deps.config.QR_SECRET,
        now,
      });

      await applyTransition(tx, { id: orderId, status }, "pickup", {
        now,
        afterCommit,
        ...(deps.idGen ? { idGen: deps.idGen } : {}),
      });

      const updated = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      return buildOrderDto(tx, updated, deps.swiggy);
    },
  );
}

export async function listHubOrders(
  prisma: PrismaClient,
  swiggy?: SwiggyPort,
): Promise<OrderDto[]> {
  const rows = await prisma.order.findMany({
    where: { status: { in: ["REDIRECTED", "AT_HUB", "READY"] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return buildOrderDtos(prisma, rows, swiggy);
}
