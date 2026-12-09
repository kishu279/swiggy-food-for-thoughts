import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  ensureE2eInfraReady,
  resolveE2eEnv,
  startE2eApiServer,
} from "./e2e-harness.js";

const requireFromApi = createRequire(
  resolve(process.cwd(), "apps/api/package.json"),
);
const { Redis } = requireFromApi("ioredis") as typeof import("ioredis");
const pg = requireFromApi("pg") as typeof import("pg");

async function apiJson<T>(
  baseUrl: string,
  path: string,
  options: { method?: string; cookie?: string; body?: unknown } = {},
): Promise<{ status: number; data: T; cookie?: string }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(options.cookie ? { Cookie: options.cookie } : {}),
    },
    ...(options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
  });

  const rawCookie = res.headers.get("set-cookie");
  const nextCookie = rawCookie ? rawCookie.split(";")[0] : undefined;
  const text = await res.text();
  const data = (text ? JSON.parse(text) : null) as T;
  if (!res.ok) {
    throw new Error(
      `API ${options.method ?? "GET"} ${path} failed (${res.status}): ${text}`,
    );
  }
  return {
    status: res.status,
    data,
    ...(nextCookie ? { cookie: nextCookie } : {}),
  };
}

async function loginCookie(
  baseUrl: string,
  role: "student" | "rider" | "hub",
  id?: string,
): Promise<string> {
  const body =
    role === "student"
      ? { role, studentId: id }
      : role === "rider"
        ? { role, riderId: id }
        : { role };
  const res = await apiJson<null>(baseUrl, "/auth/demo", {
    method: "POST",
    body,
  });
  if (!res.cookie) throw new Error(`Missing cookie for ${role} login`);
  return res.cookie;
}

async function main() {
  const envCfg = resolveE2eEnv();
  await ensureE2eInfraReady(envCfg);

  const client = new pg.Client({ connectionString: envCfg.e2eDbUrl });
  const redis = new Redis(envCfg.e2eRedisUrl);

  const now = Date.now();
  const min = (m: number) =>
    new Date(now + m * 60_000).toISOString().replace("Z", "");

  await client.connect();
  try {
    await redis.flushdb();
    await client.query(
      'TRUNCATE TABLE "MetricEvent", "Feedback", "Redirect", "RiskEvent", "PickupToken", "GroupMember", "Order", "Group", "Slot", "Hub", "Campus" CASCADE',
    );

    await client.query('INSERT INTO "Campus" ("id", "name") VALUES ($1, $2)', [
      "campus-1",
      "Campus Drop Demo Campus",
    ]);

    const hubs: Array<[string, string, number, number, number]> = [
      ["hub-gate", "Main Gate Hub", 12.9716, 77.5946, 20],
      ["hub-hostel", "Hostel Block A", 12.9722, 77.5951, 20],
      ["hub-academic", "Academic Quad", 12.9735, 77.5965, 15],
    ];
    for (const [id, name, lat, lng, cap] of hubs) {
      await client.query(
        'INSERT INTO "Hub" ("id", "campusId", "name", "lat", "lng", "capacityPerSlot") VALUES ($1, $2, $3, $4, $5, $6)',
        [id, "campus-1", name, lat, lng, cap],
      );
    }

    const slots: Array<[string, string, string, string, number]> = [
      ["slot-e2e-full", "hub-gate", min(20), min(40), 1],
      ["slot-e2e-low", "hub-gate", min(45), min(65), 5],
      ["slot-e2e-open", "hub-gate", min(70), min(90), 20],
      ["slot-e2e-ready", "hub-gate", min(40), min(60), 10],
      ["slot-e2e-assign", "hub-gate", min(95), min(115), 10],
      ["slot-e2e-arrive", "hub-gate", min(120), min(140), 10],
      ["slot-e2e-redir-src", "hub-gate", min(-5), min(25), 4],
      ["slot-e2e-expired", "hub-gate", min(-40), min(-20), 10],
      ["slot-e2e-redir-dest", "hub-hostel", min(35), min(55), 10],
      ["slot-e2e-hostel-open", "hub-hostel", min(75), min(95), 15],
      ["slot-e2e-acad-open", "hub-academic", min(75), min(95), 15],
    ];
    for (const [id, hubId, startsAt, endsAt, cap] of slots) {
      await client.query(
        'INSERT INTO "Slot" ("id", "hubId", "startsAt", "endsAt", "capacity") VALUES ($1, $2, $3, $4, $5)',
        [id, hubId, startsAt, endsAt, cap],
      );
    }
  } finally {
    await redis.quit();
    await client.end();
  }

  const server = await startE2eApiServer(envCfg);
  try {
    const base = envCfg.apiUrl;
    const hubCookie = await loginCookie(base, "hub");
    const c1 = await loginCookie(base, "student", "s1");
    const c2 = await loginCookie(base, "student", "s2");
    const c3 = await loginCookie(base, "student", "s3");
    const c4 = await loginCookie(base, "student", "s4");
    const c5 = await loginCookie(base, "student", "s5");
    const c6 = await loginCookie(base, "student", "s6");
    const cFiller = await loginCookie(base, "student", "s-filler");

    const restaurants = (
      await apiJson<Array<{ id: string; items: Array<{ id: string }> }>>(
        base,
        "/restaurants",
        { cookie: c1 },
      )
    ).data;
    const item = (rIdx: number, iIdx: number) => ({
      restaurantId: restaurants[rIdx]!.id,
      itemId: restaurants[rIdx]!.items[iIdx]!.id,
    });

    const place = async (
      cookie: string,
      hubId: string,
      slotId: string,
      rIdx: number,
      iIdx: number,
      qty = 1,
    ) => {
      const picked = item(rIdx, iIdx);
      const res = await apiJson<{ id: string; groupId: string }>(
        base,
        "/orders",
        {
          method: "POST",
          cookie,
          body: {
            hubId,
            slotId,
            pickupMode: "HUB",
            restaurantId: picked.restaurantId,
            items: [{ itemId: picked.itemId, qty }],
          },
        },
      );
      return res.data;
    };

    await place(cFiller, "hub-gate", "slot-e2e-full", 0, 0);
    for (let i = 1; i <= 4; i++) {
      const lc = await loginCookie(base, "student", `s-low-${i}`);
      await place(lc, "hub-gate", "slot-e2e-low", 0, 1);
    }

    const s1Ready = await place(c1, "hub-gate", "slot-e2e-ready", 0, 0, 2);
    await apiJson(base, "/dispatch/slots/slot-e2e-ready/assign", {
      method: "POST",
      cookie: hubCookie,
      body: { riderId: "rider-e2e-1" },
    });
    const r1 = await loginCookie(base, "rider", "rider-e2e-1");
    await apiJson(base, `/rider/groups/${s1Ready.groupId}/arrive`, {
      method: "POST",
      cookie: r1,
    });
    await apiJson(base, `/hub/orders/${s1Ready.id}/ready`, {
      method: "POST",
      cookie: hubCookie,
    });

    const s1Done = await place(c1, "hub-gate", "slot-e2e-open", 1, 0, 1);
    await apiJson(base, "/dispatch/slots/slot-e2e-open/assign", {
      method: "POST",
      cookie: hubCookie,
      body: { riderId: "rider-e2e-open" },
    });
    const rOpen = await loginCookie(base, "rider", "rider-e2e-open");
    await apiJson(base, `/rider/groups/${s1Done.groupId}/arrive`, {
      method: "POST",
      cookie: rOpen,
    });
    await apiJson(base, `/hub/orders/${s1Done.id}/ready`, {
      method: "POST",
      cookie: hubCookie,
    });
    const s1Qr = await apiJson<{ token: string }>(
      base,
      `/orders/${s1Done.id}/qr`,
      { cookie: c1 },
    );
    await apiJson(base, "/hub/scan", {
      method: "POST",
      cookie: hubCookie,
      body: { token: s1Qr.data.token },
    });
    await apiJson(base, "/feedback", {
      method: "POST",
      cookie: c1,
      body: {
        orderId: s1Done.id,
        rating: 5,
        tag: "ON_TIME",
        note: "Fast and smooth pickup!",
      },
    });

    const s3Done = await place(c3, "hub-gate", "slot-e2e-open", 4, 0, 2);
    await apiJson(base, "/dispatch/slots/slot-e2e-open/assign", {
      method: "POST",
      cookie: hubCookie,
      body: { riderId: "rider-e2e-open" },
    });
    await apiJson(base, `/rider/groups/${s3Done.groupId}/arrive`, {
      method: "POST",
      cookie: rOpen,
    });
    await apiJson(base, `/hub/orders/${s3Done.id}/ready`, {
      method: "POST",
      cookie: hubCookie,
    });
    const s3Qr = await apiJson<{ token: string }>(
      base,
      `/orders/${s3Done.id}/qr`,
      { cookie: c3 },
    );
    await apiJson(base, "/hub/scan", {
      method: "POST",
      cookie: hubCookie,
      body: { token: s3Qr.data.token },
    });
    await place(c3, "hub-gate", "slot-e2e-open", 1, 1, 1);

    await place(c4, "hub-gate", "slot-e2e-assign", 3, 0, 1);
    await apiJson(base, "/dispatch/slots/slot-e2e-assign/assign", {
      method: "POST",
      cookie: hubCookie,
      body: { riderId: "rider-e2e-2" },
    });

    const s5AtHub = await place(c5, "hub-gate", "slot-e2e-arrive", 0, 2, 2);
    await apiJson(base, "/dispatch/slots/slot-e2e-arrive/assign", {
      method: "POST",
      cookie: hubCookie,
      body: { riderId: "rider-e2e-3" },
    });
    const r3 = await loginCookie(base, "rider", "rider-e2e-3");
    await apiJson(base, `/rider/groups/${s5AtHub.groupId}/arrive`, {
      method: "POST",
      cookie: r3,
    });

    const s2Cancel = await place(c2, "hub-gate", "slot-e2e-open", 3, 1, 1);
    await apiJson(base, `/orders/${s2Cancel.id}/cancel`, {
      method: "POST",
      cookie: c2,
    });

    const s2Redir = await place(c2, "hub-gate", "slot-e2e-redir-src", 2, 0, 1);
    await apiJson(base, "/dispatch/slots/slot-e2e-redir-src/assign", {
      method: "POST",
      cookie: hubCookie,
      body: { riderId: "rider-e2e-4" },
    });
    const r4 = await loginCookie(base, "rider", "rider-e2e-4");
    await apiJson(base, `/rider/groups/${s2Redir.groupId}/arrive`, {
      method: "POST",
      cookie: r4,
    });
    await apiJson(base, `/hub/orders/${s2Redir.id}/ready`, {
      method: "POST",
      cookie: hubCookie,
    });
    for (let i = 1; i <= 3; i++) {
      const fc = await loginCookie(base, "student", `s-cong-${i}`);
      await place(fc, "hub-gate", "slot-e2e-redir-src", 2, 1, 1);
    }

    const s6Expired = await place(c6, "hub-gate", "slot-e2e-expired", 2, 2, 1);
    await apiJson(base, "/dispatch/slots/slot-e2e-expired/assign", {
      method: "POST",
      cookie: hubCookie,
      body: { riderId: "rider-e2e-5" },
    });
    const r5 = await loginCookie(base, "rider", "rider-e2e-5");
    await apiJson(base, `/rider/groups/${s6Expired.groupId}/arrive`, {
      method: "POST",
      cookie: r5,
    });
    await apiJson(base, `/hub/orders/${s6Expired.id}/ready`, {
      method: "POST",
      cookie: hubCookie,
    });

    await apiJson(base, "/demo/clock/advance", {
      method: "POST",
      cookie: hubCookie,
      body: { minutes: 30 },
    });
    await apiJson(base, "/demo/risk/tick", {
      method: "POST",
      cookie: hubCookie,
    });

    console.log(
      "ui-seed complete on campus_drop_e2e (s1..s6 seeded across all OrderStatus states + full/low slots).",
    );
  } finally {
    await server.stop();
  }
}

void main();
