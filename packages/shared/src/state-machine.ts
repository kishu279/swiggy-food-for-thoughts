import { DomainError } from "./errors.js";

export const ORDER_STATUSES = [
  "CREATED",
  "CONFIRMED",
  "ASSIGNED",
  "AT_HUB",
  "READY",
  "PICKED_UP",
  "REDIRECTED",
  "FAILED_PICKUP",
  "CANCELLED",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_EVENTS = [
  "confirm",
  "assign",
  "arrive_hub",
  "mark_ready",
  "pickup",
  "redirect",
  "flag_failed",
  "cancel",
] as const;

export type OrderEvent = (typeof ORDER_EVENTS)[number];

export const TERMINAL_STATUSES: readonly OrderStatus[] = [
  "PICKED_UP",
  "CANCELLED",
] as const;

export const CAPACITY_STATUSES: readonly OrderStatus[] = [
  "CREATED",
  "CONFIRMED",
  "ASSIGNED",
  "AT_HUB",
  "READY",
  "PICKED_UP",
  "REDIRECTED",
  "FAILED_PICKUP",
] as const;

export const TRANSITIONS: Readonly<
  Record<OrderStatus, Readonly<Partial<Record<OrderEvent, OrderStatus>>>>
> = {
  CREATED: {
    confirm: "CONFIRMED",
    cancel: "CANCELLED",
  },
  CONFIRMED: {
    assign: "ASSIGNED",
    cancel: "CANCELLED",
  },
  ASSIGNED: {
    arrive_hub: "AT_HUB",
    cancel: "CANCELLED",
  },
  AT_HUB: {
    mark_ready: "READY",
  },
  READY: {
    pickup: "PICKED_UP",
    redirect: "REDIRECTED",
    flag_failed: "FAILED_PICKUP",
  },
  FAILED_PICKUP: {
    redirect: "REDIRECTED",
  },
  REDIRECTED: {
    arrive_hub: "AT_HUB",
  },
  PICKED_UP: {},
  CANCELLED: {},
} as const;

export interface TransitionRecord {
  orderId: string;
  from: OrderStatus;
  to: OrderStatus;
  event: OrderEvent;
  at: Date;
}

export interface TransitionContext {
  now: Date;
  onTransition?: (record: TransitionRecord) => void;
}

export interface StatefulOrder {
  id: string;
  status: OrderStatus;
}

export function transition(
  order: StatefulOrder,
  event: OrderEvent,
  ctx?: TransitionContext,
): OrderStatus {
  const allowed = TRANSITIONS[order.status];
  const next = allowed[event];
  if (next === undefined) {
    throw new DomainError(
      "ILLEGAL_TRANSITION",
      `Cannot apply event "${event}" to order "${order.id}" in status "${order.status}"`,
    );
  }
  if (ctx?.onTransition !== undefined) {
    ctx.onTransition({
      orderId: order.id,
      from: order.status,
      to: next,
      event,
      at: ctx.now,
    });
  }
  return next;
}
