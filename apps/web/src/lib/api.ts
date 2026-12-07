import type {
  CreateFeedbackInput,
  FeedbackDto,
  GroupStatus,
  MetricsSummary,
  OrderStatus,
} from "@campus-drop/shared";

export const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";

export type DemoRole = "student" | "rider" | "hub";

export interface HubDto {
  id: string;
  name: string;
  lat: number;
  lng: number;
  capacityPerSlot: number;
}

export interface SlotDto {
  id: string;
  hubId: string;
  startsAt: string;
  endsAt: string;
  capacity: number;
  booked: number;
  remaining: number;
}

export interface OrderDto {
  id: string;
  studentId: string;
  hubId: string;
  slotId: string;
  groupId: string | null;
  riderId: string | null;
  pickupMode: "HUB";
  status: OrderStatus;
  swiggyOrderRef: string;
  holdUntil: string;
  createdAt: string;
}

export interface GroupDto {
  id: string;
  hubId: string;
  slotId: string;
  status: GroupStatus;
  memberCount: number;
  optedInCount?: number;
}

export interface PickupQrDto {
  token: string;
  expiresAt: string;
}

export interface RiderGroupSummaryDto {
  id: string;
  hubId: string;
  slotId: string;
  status: GroupStatus;
  memberCount: number;
  riderOrderCount: number;
  pendingArrivalCount: number;
}

export interface HealthDto {
  ok: true;
  demoControls: boolean;
}

export interface RiskTickResultDto {
  skipped: boolean;
  failedCount: number;
  warnedCount: number;
  redirectedCount: number;
}

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });

  const body = (await response.json().catch(() => null)) as
    ({ code?: string; message?: string } & T) | null;

  if (!response.ok) {
    throw new ApiClientError(
      response.status,
      body?.code ?? "HTTP_ERROR",
      body?.message ?? `Request failed (${response.status})`,
    );
  }

  return body as T;
}

export async function demoLogin(
  role: DemoRole,
  options?: { studentId?: string; riderId?: string },
): Promise<void> {
  const payload =
    role === "student"
      ? { role, studentId: options?.studentId ?? "stu-1" }
      : role === "rider"
        ? { role, riderId: options?.riderId ?? "rider-1" }
        : { role };
  await request<null>("/auth/demo", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchHubs(): Promise<HubDto[]> {
  return request<HubDto[]>("/hubs");
}

export async function fetchSlots(hubId: string): Promise<SlotDto[]> {
  return request<SlotDto[]>(`/slots?hubId=${encodeURIComponent(hubId)}`);
}

export async function fetchOrders(): Promise<OrderDto[]> {
  return request<OrderDto[]>("/orders");
}

export async function fetchOrder(orderId: string): Promise<OrderDto> {
  return request<OrderDto>(`/orders/${encodeURIComponent(orderId)}`);
}

export async function createOrder(input: {
  hubId: string;
  slotId: string;
  swiggyOrderRef: string;
}): Promise<OrderDto> {
  return request<OrderDto>("/orders", {
    method: "POST",
    body: JSON.stringify({
      ...input,
      pickupMode: "HUB",
    }),
  });
}

export async function fetchGroup(groupId: string): Promise<GroupDto> {
  return request<GroupDto>(`/groups/${encodeURIComponent(groupId)}`);
}

export async function joinGroupTracking(
  groupId: string,
  orderId: string,
): Promise<GroupDto> {
  return request<GroupDto>(`/groups/${encodeURIComponent(groupId)}/join`, {
    method: "POST",
    body: JSON.stringify({ orderId }),
  });
}

export async function fetchOrderQr(orderId: string): Promise<PickupQrDto> {
  return request<PickupQrDto>(`/orders/${encodeURIComponent(orderId)}/qr`);
}

export async function fetchRiderGroups(): Promise<RiderGroupSummaryDto[]> {
  return request<RiderGroupSummaryDto[]>("/rider/groups");
}

export async function arriveRiderGroup(
  groupId: string,
): Promise<{ transitioned: number }> {
  return request<{ transitioned: number }>(
    `/rider/groups/${encodeURIComponent(groupId)}/arrive`,
    { method: "POST" },
  );
}

export async function fetchHubOrders(): Promise<OrderDto[]> {
  return request<OrderDto[]>("/hub/orders");
}

export async function markHubOrderReady(orderId: string): Promise<OrderDto> {
  return request<OrderDto>(`/hub/orders/${encodeURIComponent(orderId)}/ready`, {
    method: "POST",
  });
}

export async function scanHubToken(token: string): Promise<OrderDto> {
  return request<OrderDto>("/hub/scan", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export async function fetchHealth(): Promise<HealthDto> {
  return request<HealthDto>("/health");
}

export async function advanceDemoClock(
  minutes: number,
): Promise<{ now: string }> {
  return request<{ now: string }>("/demo/clock/advance", {
    method: "POST",
    body: JSON.stringify({ minutes }),
  });
}

export async function triggerDemoRiskTick(): Promise<RiskTickResultDto> {
  return request<RiskTickResultDto>("/demo/risk/tick", {
    method: "POST",
  });
}

export async function submitOrderFeedback(
  input: CreateFeedbackInput,
): Promise<FeedbackDto> {
  return request<FeedbackDto>("/feedback", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function fetchMetricsSummary(query?: {
  from?: string;
  to?: string;
}): Promise<MetricsSummary> {
  const params = new URLSearchParams();
  if (query?.from) {
    params.set("from", query.from);
  }
  if (query?.to) {
    params.set("to", query.to);
  }
  const qs = params.toString();
  return request<MetricsSummary>(`/metrics/summary${qs ? `?${qs}` : ""}`);
}
