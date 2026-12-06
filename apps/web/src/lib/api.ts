import type { GroupStatus, OrderStatus } from "@campus-drop/shared";

export const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";

export type DemoRole = "student" | "rider" | "hub";

export interface HubDto {
  id: string;
  name: string;
  lat: number;
  lng: number;
  active: boolean;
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
  optedInCount: number;
  orders: Array<{
    id: string;
    status: OrderStatus;
    optedIn: boolean;
  }>;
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
): Promise<{ role: DemoRole; studentId?: string }> {
  return request("/auth/demo-login", {
    method: "POST",
    body: JSON.stringify(
      role === "student" ? { role, studentId: studentId ?? "stu-1" } : { role },
    ),
  });
}

export async function fetchHubs(): Promise<HubDto[]> {
  const res = await request<{ hubs: HubDto[] }>("/hubs");
  return res.hubs;
}

export async function fetchSlots(hubId: string): Promise<SlotDto[]> {
  const res = await request<{ slots: SlotDto[] }>(
    `/slots?hubId=${encodeURIComponent(hubId)}`,
  );
  return res.slots;
}

export async function fetchOrders(): Promise<OrderDto[]> {
  const res = await request<{ orders: OrderDto[] }>("/orders");
  return res.orders;
}

export async function fetchOrder(orderId: string): Promise<OrderDto> {
  const res = await request<{ order: OrderDto }>(
    `/orders/${encodeURIComponent(orderId)}`,
  );
  return res.order;
}

export async function createOrder(input: {
  hubId: string;
  slotId: string;
  swiggyOrderRef: string;
}): Promise<OrderDto> {
  const res = await request<{ order: OrderDto }>("/orders", {
    method: "POST",
    body: JSON.stringify({
      ...input,
      pickupMode: "HUB",
    }),
  });
  return res.order;
}

export async function fetchGroup(groupId: string): Promise<GroupDto> {
  const res = await request<{ group: GroupDto }>(
    `/groups/${encodeURIComponent(groupId)}`,
  );
  return res.group;
}

export async function setGroupOptIn(
  groupId: string,
  orderId: string,
  optIn: boolean,
): Promise<GroupDto> {
  const res = await request<{ group: GroupDto }>(
    `/groups/${encodeURIComponent(groupId)}/join`,
    {
      method: "POST",
      body: JSON.stringify({ orderId, optIn }),
    },
  );
  return res.group;
}
