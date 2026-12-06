import { z } from "zod";
import { GroupStatusSchema } from "./schemas/groups.js";
import { ORDER_STATUSES } from "./state-machine.js";

export const OrderStatusPayloadSchema = z.object({
  orderId: z.string().min(1),
  status: z.enum(ORDER_STATUSES),
  at: z.string().datetime(),
});

export const GroupUpdatedPayloadSchema = z.object({
  groupId: z.string().min(1),
  memberCount: z.number().int().nonnegative(),
  status: GroupStatusSchema,
  etaMinutes: z.number().int().nonnegative().optional(),
});

export const RiskRedirectPayloadSchema = z.object({
  orderId: z.string().min(1),
  action: z.string().min(1),
  message: z.string().min(1),
});

export const RoomJoinPayloadSchema = z.object({
  room: z.string().regex(/^(group|order|hub):[a-zA-Z0-9_-]+$/),
});

export const SOCKET_EVENTS = {
  ORDER_STATUS: "order.status",
  GROUP_UPDATED: "group.updated",
  RISK_REDIRECT: "risk.redirect",
  ROOM_JOIN: "room.join",
} as const;

export type OrderStatusPayload = z.infer<typeof OrderStatusPayloadSchema>;
export type GroupUpdatedPayload = z.infer<typeof GroupUpdatedPayloadSchema>;
export type RiskRedirectPayload = z.infer<typeof RiskRedirectPayloadSchema>;
export type RoomJoinPayload = z.infer<typeof RoomJoinPayloadSchema>;
