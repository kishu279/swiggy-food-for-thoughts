import type { OrderStatus } from "./state-machine.js";

export type GroupStatus = "FORMING" | "ASSIGNED" | "AT_HUB" | "CLOSED";

const GROUP_TERMINAL_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "PICKED_UP",
  "CANCELLED",
  "FAILED_PICKUP",
]);

export function deriveGroupStatus(
  memberStatuses: readonly OrderStatus[],
): GroupStatus {
  if (memberStatuses.length === 0) {
    return "FORMING";
  }

  if (memberStatuses.every((s) => GROUP_TERMINAL_STATUSES.has(s))) {
    return "CLOSED";
  }

  const active = memberStatuses.filter((s) => !GROUP_TERMINAL_STATUSES.has(s));

  if (active.some((s) => s === "AT_HUB" || s === "READY")) {
    return "AT_HUB";
  }

  if (active.some((s) => s === "ASSIGNED" || s === "REDIRECTED")) {
    return "ASSIGNED";
  }

  return "FORMING";
}
