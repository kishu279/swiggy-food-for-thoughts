import {
  type GroupUpdatedPayload,
  GroupUpdatedPayloadSchema,
  type OrderStatusPayload,
  OrderStatusPayloadSchema,
  type RiskRedirectPayload,
  RiskRedirectPayloadSchema,
  SOCKET_EVENTS,
} from "@campus-drop/shared";
import { io, type Socket } from "socket.io-client";
import { API_URL } from "./api.js";

export interface RoomJoinAck {
  ok: boolean;
  room?: string;
  code?: string;
  message?: string;
}

export function createCampusSocket(): Socket {
  return io(API_URL, {
    withCredentials: true,
    transports: ["websocket", "polling"],
  });
}

export function joinRoom(socket: Socket, room: string): Promise<RoomJoinAck> {
  return new Promise((resolve) => {
    socket.emit(SOCKET_EVENTS.ROOM_JOIN, { room }, (ack: RoomJoinAck) => {
      resolve(ack);
    });
  });
}

export function subscribeOrderStatus(
  socket: Socket,
  handler: (payload: OrderStatusPayload) => void,
): () => void {
  const listener = (raw: unknown) => {
    const parsed = OrderStatusPayloadSchema.safeParse(raw);
    if (parsed.success) {
      handler(parsed.data);
    }
  };
  socket.on(SOCKET_EVENTS.ORDER_STATUS, listener);
  return () => {
    socket.off(SOCKET_EVENTS.ORDER_STATUS, listener);
  };
}

export function subscribeGroupUpdated(
  socket: Socket,
  handler: (payload: GroupUpdatedPayload) => void,
): () => void {
  const listener = (raw: unknown) => {
    const parsed = GroupUpdatedPayloadSchema.safeParse(raw);
    if (parsed.success) {
      handler(parsed.data);
    }
  };
  socket.on(SOCKET_EVENTS.GROUP_UPDATED, listener);
  return () => {
    socket.off(SOCKET_EVENTS.GROUP_UPDATED, listener);
  };
}

export function subscribeRiskRedirect(
  socket: Socket,
  handler: (payload: RiskRedirectPayload) => void,
): () => void {
  const listener = (raw: unknown) => {
    const parsed = RiskRedirectPayloadSchema.safeParse(raw);
    if (parsed.success) {
      handler(parsed.data);
    }
  };
  socket.on(SOCKET_EVENTS.RISK_REDIRECT, listener);
  return () => {
    socket.off(SOCKET_EVENTS.RISK_REDIRECT, listener);
  };
}
