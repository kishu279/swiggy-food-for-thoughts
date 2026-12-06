import type { GroupStatus, OrderStatus } from "@campus-drop/shared";
import type { Logger } from "pino";

export interface OrderStatusEvent {
  orderId: string;
  hubId: string;
  groupId: string | null;
  status: OrderStatus;
  at: Date;
}

export interface GroupUpdatedEvent {
  groupId: string;
  memberCount: number;
  status: GroupStatus;
  etaMinutes?: number;
}

export interface RiskRedirectEvent {
  orderId: string;
  action: string;
  message: string;
}

export interface EventBus {
  publishOrderStatus(event: OrderStatusEvent): Promise<void> | void;
  publishGroupUpdated(event: GroupUpdatedEvent): Promise<void> | void;
  publishRiskRedirect(event: RiskRedirectEvent): Promise<void> | void;
}

export const noopEventBus: EventBus = {
  publishOrderStatus: () => undefined,
  publishGroupUpdated: () => undefined,
  publishRiskRedirect: () => undefined,
};

export async function safePublishOrderStatus(
  eventBus: EventBus,
  logger: Logger,
  event: OrderStatusEvent,
): Promise<void> {
  try {
    await eventBus.publishOrderStatus(event);
  } catch (err) {
    logger.error(
      { orderId: event.orderId, status: event.status, err },
      "Failed to publish order.status event",
    );
  }
}

export async function safePublishGroupUpdated(
  eventBus: EventBus,
  logger: Logger,
  event: GroupUpdatedEvent,
): Promise<void> {
  try {
    await eventBus.publishGroupUpdated(event);
  } catch (err) {
    logger.error(
      { groupId: event.groupId, status: event.status, err },
      "Failed to publish group.updated event",
    );
  }
}
