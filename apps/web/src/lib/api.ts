import type {
  CreateFeedbackInput,
  CreateOrderInput,
  DemoRole,
  FeedbackDto,
  GroupDto,
  HealthDto,
  HubDto,
  MetricsSummary,
  OrderDto,
  PickupQrDto,
  Restaurant,
  SlotDto,
} from "@campus-drop/shared";

import { parseRealtimeMode, type RealtimeEnvMode } from "./realtime-mode.js";

export const API_URL: string =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.PROD ? "/api" : "http://localhost:3000");

export const REALTIME_MODE: RealtimeEnvMode = parseRealtimeMode(
  import.meta.env.VITE_REALTIME,
);

export const DEMO_BANNER_ENABLED: boolean =
  import.meta.env.VITE_DEMO_BANNER === "true";

export function resolveSocketPath(): string {
  const configured = import.meta.env.VITE_SOCKET_PATH?.trim();
  if (configured) return configured;
  if (API_URL.startsWith("/")) {
    const trimmed = API_URL.replace(/\/+$/, "");
    return trimmed ? `${trimmed}/socket.io` : "/socket.io";
  }
  return "/socket.io";
}

export type {
  CreateFeedbackInput,
  CreateOrderInput,
  DemoRole,
  FeedbackDto,
  GroupDto,
  HealthDto,
  HubDto,
  MetricsSummary,
  OrderDto,
  PickupQrDto,
  Restaurant,
  SlotDto,
};

export interface RiskTickResultDto {
  skipped: boolean;
  failedCount: number;
  warnedCount: number;
  redirectedCount: number;
}

export interface RiderGroupSummaryDto {
  id: string;
  hubId: string;
  slotId: string;
  status: GroupDto["status"];
  memberCount: number;
  riderOrderCount: number;
  pendingArrivalCount: number;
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
      body?.code ?? "INTERNAL",
      body?.message ?? "Request failed",
    );
  }

  return body as T;
}

export async function demoLogin(
  role: DemoRole,
  options?: { studentId?: string; riderId?: string; staffCode?: string },
): Promise<void> {
  const staffCode = options?.staffCode?.trim();
  const payload =
    role === "student"
      ? { role, studentId: options?.studentId ?? "stu-1" }
      : role === "rider"
        ? {
            role,
            riderId: options?.riderId ?? "rider-1",
            ...(staffCode ? { staffCode } : {}),
          }
        : { role, ...(staffCode ? { staffCode } : {}) };
  await request<null>("/auth/demo", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function demoLogout(): Promise<void> {
  await request<null>("/auth/logout", { method: "POST" });
}

export async function fetchHubs(signal?: AbortSignal): Promise<HubDto[]> {
  return request<HubDto[]>("/hubs", signal ? { signal } : undefined);
}

export async function fetchSlots(
  hubId: string,
  signal?: AbortSignal,
): Promise<SlotDto[]> {
  return request<SlotDto[]>(
    `/slots?hubId=${encodeURIComponent(hubId)}`,
    signal ? { signal } : undefined,
  );
}

export async function fetchRestaurants(
  signal?: AbortSignal,
): Promise<Restaurant[]> {
  return request<Restaurant[]>("/restaurants", signal ? { signal } : undefined);
}

export async function fetchOrders(signal?: AbortSignal): Promise<OrderDto[]> {
  return request<OrderDto[]>("/orders", signal ? { signal } : undefined);
}

export async function fetchOrder(
  orderId: string,
  signal?: AbortSignal,
): Promise<OrderDto> {
  return request<OrderDto>(
    `/orders/${encodeURIComponent(orderId)}`,
    signal ? { signal } : undefined,
  );
}

export async function createOrder(input: CreateOrderInput): Promise<OrderDto> {
  return request<OrderDto>("/orders", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function cancelOrder(orderId: string): Promise<OrderDto> {
  return request<OrderDto>(`/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: "POST",
  });
}

export async function fetchGroup(
  groupId: string,
  signal?: AbortSignal,
): Promise<GroupDto> {
  return request<GroupDto>(
    `/groups/${encodeURIComponent(groupId)}`,
    signal ? { signal } : undefined,
  );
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

export async function fetchOrderQr(
  orderId: string,
  signal?: AbortSignal,
): Promise<PickupQrDto> {
  return request<PickupQrDto>(
    `/orders/${encodeURIComponent(orderId)}/qr`,
    signal ? { signal } : undefined,
  );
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

export async function fetchHealth(signal?: AbortSignal): Promise<HealthDto> {
  return request<HealthDto>("/health", signal ? { signal } : undefined);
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
