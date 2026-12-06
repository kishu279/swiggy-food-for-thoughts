import type { GroupStatus, OrderStatus } from "@campus-drop/shared";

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
  studentId?: string,
): Promise<void> {
  await request<null>("/auth/demo", {
    method: "POST",
    body: JSON.stringify(
      role === "student" ? { role, studentId: studentId ?? "stu-1" } : { role },
    ),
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
