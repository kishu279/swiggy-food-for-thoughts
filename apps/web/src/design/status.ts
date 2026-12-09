import type { OrderStatus } from "@campus-drop/shared";
import type { IconName } from "../components/Icon.js";

export type StatusTone = "info" | "success" | "warning" | "danger" | "neutral";

export interface OrderStatusMeta {
  label: string;
  tone: StatusTone;
  icon: IconName;
  step: number | null;
}

export const TRACKING_STEPS = [
  { key: "CONFIRMED", label: "Confirmed" },
  { key: "ASSIGNED", label: "Rider assigned" },
  { key: "AT_HUB", label: "At hub" },
  { key: "READY", label: "Ready" },
  { key: "PICKED_UP", label: "Picked up" },
] as const;

export const ORDER_STATUS_META: Record<OrderStatus, OrderStatusMeta> = {
  CREATED: {
    label: "Placed",
    tone: "neutral",
    icon: "clock",
    step: 0,
  },
  CONFIRMED: {
    label: "Confirmed",
    tone: "info",
    icon: "checkCircle",
    step: 1,
  },
  ASSIGNED: {
    label: "Rider assigned",
    tone: "info",
    icon: "bike",
    step: 2,
  },
  AT_HUB: {
    label: "Rider at hub",
    tone: "info",
    icon: "mapPin",
    step: 3,
  },
  READY: {
    label: "Ready to pick up",
    tone: "success",
    icon: "qr",
    step: 4,
  },
  PICKED_UP: {
    label: "Picked up",
    tone: "success",
    icon: "packageCheck",
    step: 5,
  },
  REDIRECTED: {
    label: "Moved to another hub",
    tone: "warning",
    icon: "route",
    step: 2,
  },
  FAILED_PICKUP: {
    label: "Pickup missed",
    tone: "danger",
    icon: "alertTriangle",
    step: null,
  },
  CANCELLED: {
    label: "Cancelled",
    tone: "neutral",
    icon: "xCircle",
    step: null,
  },
};
