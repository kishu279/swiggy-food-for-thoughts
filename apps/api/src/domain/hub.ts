import { DomainError, type OrderDto } from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { Clock } from "../clock.js";
import type { AppConfig } from "../config.js";
import { consumePickupTokenInTx, issuePickupTokenInTx } from "../qr/token.js";
import type { EventBus } from "./events.js";
import { toOrderDto } from "./orders.js";
import { applyTransition, withTransactionAndEvents } from "./transitions.js";

export async function markOrderReady(
  deps: {
    prisma: PrismaClient;
    config: AppConfig;
    clock: Clock;
    logger: Logger;
    eventBus?: EventBus;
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
        { now, afterCommit },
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
      return toOrderDto(updated);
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
      });

      const updated = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      return toOrderDto(updated);
    },
  );
}

export async function listHubOrders(prisma: PrismaClient): Promise<OrderDto[]> {
  const rows = await prisma.order.findMany({
    where: { status: { in: ["REDIRECTED", "AT_HUB", "READY"] } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => toOrderDto(row));
}
