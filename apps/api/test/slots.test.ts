import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseConfig, type AppConfig } from "../src/config.js";
import { planBatches } from "../src/dispatch/batch.js";
import { reconcileSlotCounters } from "../src/domain/slots.js";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/http/auth.js";
import { createLogger } from "../src/logger.js";
import { createRedisClient, slotBookedKey } from "../src/redis/client.js";
import { MockSwiggyAdapter } from "../src/swiggy/mock.js";

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_test?schema=public";
const TEST_REDIS_URL = process.env.TEST_REDIS_URL || "redis://localhost:6379/1";

function makeTestConfig(overrides?: Record<string, string>): AppConfig {
  return parseConfig({
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: TEST_DB_URL,
    REDIS_URL: TEST_REDIS_URL,
    COOKIE_SECRET: "test-cookie-secret-at-least-32-characters-long",
    WEB_ORIGIN: "http://localhost:5173",
    QR_SECRET: "test-qr-secret-at-least-32-characters-long",
    QR_GRACE_MINUTES: "15",
    HOLD_MINUTES: "15",
    MAX_HOLD_MINUTES: "30",
    SWIGGY_ADAPTER: "mock",
    AI_REDIRECT_ENABLED: "false",
    ANTHROPIC_API_KEY: "",
    AI_TIMEOUT_MS: "2000",
    RISK_JOB_INTERVAL_MS: "30000",
    ...overrides,
  });
}

describe("Slots, Concurrency & Dispatch", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  const fixedNow = new Date("2026-12-06T11:30:00.000Z");
  const clock = { now: () => fixedNow };
  const config = makeTestConfig();
  const logger = createLogger("silent");
  const app = createApp({ config, prisma, redis, swiggy, clock, logger });

  function studentCookie(studentId: string): string {
    const token = createSessionToken(
      { role: "student", studentId },
      config.COOKIE_SECRET,
    );
    return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
  }

  function hubCookie(): string {
    const token = createSessionToken({ role: "hub" }, config.COOKIE_SECRET);
    return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
  }

  beforeAll(async () => {
    await prisma.$connect();
    await redis.connect();
  });

  afterAll(async () => {
    await redis.quit();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    const dbName = new URL(TEST_DB_URL).pathname.replace(/^\//, "");
    if (!dbName.endsWith("_test")) {
      throw new Error(`Refusing to truncate non-test database "${dbName}"`);
    }
    await redis.flushdb();
    swiggy.reset();
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "MetricEvent", "Feedback", "Redirect", "RiskEvent", "PickupToken", "GroupMember", "Order", "Group", "Slot", "Hub", "Campus" CASCADE',
    );
    await prisma.campus.create({
      data: { id: "campus-1", name: "Demo Tech Campus" },
    });
    await prisma.hub.createMany({
      data: [
        {
          id: "hub-gate",
          campusId: "campus-1",
          name: "Main Gate Hub",
          lat: 12.9716,
          lng: 77.5946,
          capacityPerSlot: 20,
        },
        {
          id: "hub-hostel",
          campusId: "campus-1",
          name: "Hostel Block A Lobby",
          lat: 12.9731,
          lng: 77.5962,
          capacityPerSlot: 15,
        },
      ],
    });
    await prisma.slot.create({
      data: {
        id: "hub-gate-s1",
        hubId: "hub-gate",
        startsAt: new Date("2026-12-06T12:00:00.000Z"),
        endsAt: new Date("2026-12-06T12:30:00.000Z"),
        capacity: 10,
      },
    });
  });

  it("T-CC-01 50 parallel bookings against capacity 10 -> exactly 10 x 201 and 40 x 409 SLOT_FULL", async () => {
    const requests = Array.from({ length: 50 }, (_, idx) =>
      request(app)
        .post("/orders")
        .set("Cookie", studentCookie(`stu-${idx + 1}`))
        .send({
          hubId: "hub-gate",
          slotId: "hub-gate-s1",
          pickupMode: "HUB",
        }),
    );

    const responses = await Promise.all(requests);
    const created = responses.filter((r) => r.status === 201);
    const full = responses.filter(
      (r) => r.status === 409 && r.body.code === "SLOT_FULL",
    );

    expect(created).toHaveLength(10);
    expect(full).toHaveLength(40);

    const redisVal = await redis.get(slotBookedKey("hub-gate-s1"));
    expect(redisVal).toBe("10");

    const dbCount = await prisma.order.count({
      where: { slotId: "hub-gate-s1" },
    });
    expect(dbCount).toBe(10);
  });

  it("T-CC-02 cancel decrements; double cancel returns 409 with no second decrement; forged 0 stays 0", async () => {
    const cookie = studentCookie("stu-cancel");
    const res = await request(app)
      .post("/orders")
      .set("Cookie", cookie)
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(201);

    expect(await redis.get(slotBookedKey("hub-gate-s1"))).toBe("1");

    const cancel1 = await request(app)
      .post(`/orders/${res.body.id}/cancel`)
      .set("Cookie", cookie)
      .expect(200);
    expect(cancel1.body.status).toBe("CANCELLED");
    expect(await redis.get(slotBookedKey("hub-gate-s1"))).toBe("0");

    const cancel2 = await request(app)
      .post(`/orders/${res.body.id}/cancel`)
      .set("Cookie", cookie)
      .expect(409);
    expect(cancel2.body.code).toBe("ILLEGAL_TRANSITION");
    expect(await redis.get(slotBookedKey("hub-gate-s1"))).toBe("0");

    // Forge key to 0 on an active order, cancel must keep counter at 0 (floor-at-zero)
    const res2 = await request(app)
      .post("/orders")
      .set("Cookie", cookie)
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(201);
    await redis.set(slotBookedKey("hub-gate-s1"), "0");
    await request(app)
      .post(`/orders/${res2.body.id}/cancel`)
      .set("Cookie", cookie)
      .expect(200);
    expect(await redis.get(slotBookedKey("hub-gate-s1"))).toBe("0");
  });

  it("T-CC-03 boot reconciliation repairs deleted or drifted Redis counters from DB", async () => {
    await request(app)
      .post("/orders")
      .set("Cookie", studentCookie("stu-rec-1"))
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(201);
    await request(app)
      .post("/orders")
      .set("Cookie", studentCookie("stu-rec-2"))
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(201);

    // Force drift: wrong value
    await redis.set(slotBookedKey("hub-gate-s1"), "99");
    await reconcileSlotCounters(redis, prisma);
    expect(await redis.get(slotBookedKey("hub-gate-s1"))).toBe("2");

    // Force drift: deleted key
    await redis.del(slotBookedKey("hub-gate-s1"));
    await reconcileSlotCounters(redis, prisma);
    expect(await redis.get(slotBookedKey("hub-gate-s1"))).toBe("2");
  });

  it("T-CC-04 Redis flushed mid-test -> next booking re-seeds from DB and enforces capacity", async () => {
    for (let i = 0; i < 10; i += 1) {
      await request(app)
        .post("/orders")
        .set("Cookie", studentCookie(`stu-flush-${i}`))
        .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
        .expect(201);
    }

    await redis.flushdb();

    const eleventh = await request(app)
      .post("/orders")
      .set("Cookie", studentCookie("stu-flush-11"))
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(409);

    expect(eleventh.body.code).toBe("SLOT_FULL");
    expect(await redis.get(slotBookedKey("hub-gate-s1"))).toBe("10");
  });

  it("T-CC-05 Swiggy failure leaves counter unchanged and creates zero orders under 20 parallel failures", async () => {
    await prisma.slot.create({
      data: {
        id: "hub-gate-s2",
        hubId: "hub-gate",
        startsAt: new Date("2026-12-06T13:00:00.000Z"),
        endsAt: new Date("2026-12-06T13:30:00.000Z"),
        capacity: 20,
      },
    });
    const failingSwiggy = {
      listRestaurants: () => swiggy.listRestaurants(),
      getRestaurant: (id: string) => swiggy.getRestaurant(id),
      setPrepWindow: (ref: string, readyBy: Date) =>
        swiggy.setPrepWindow(ref, readyBy),
      requestBatchPickup: (
        input: Parameters<typeof swiggy.requestBatchPickup>[0],
      ) => swiggy.requestBatchPickup(input),
      grantReward: (input: Parameters<typeof swiggy.grantReward>[0]) =>
        swiggy.grantReward(input),
      placeOrder: async () => {
        const { DomainError } = await import("@campus-drop/shared");
        throw new DomainError("SWIGGY_UNAVAILABLE", "Injected outage");
      },
    };
    const failApp = createApp({
      config,
      prisma,
      redis,
      swiggy: failingSwiggy,
      clock,
      logger,
    });

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        request(failApp)
          .post("/orders")
          .set("Cookie", studentCookie(`stu-fail-${i}`))
          .send({
            hubId: "hub-gate",
            slotId: "hub-gate-s2",
            pickupMode: "HUB",
          }),
      ),
    );

    for (const r of responses) {
      expect(r.status).toBe(502);
      expect(r.body.code).toBe("SWIGGY_UNAVAILABLE");
    }
    expect(await redis.get(slotBookedKey("hub-gate-s2"))).toBe("0");
    expect(await prisma.order.count()).toBe(0);
  });

  it("T-CC-06 Redis unreachable -> 503 REDIS_UNAVAILABLE and zero orders", async () => {
    const closedRedis = createRedisClient("redis://127.0.0.1:6399/1");
    const downApp = createApp({
      config,
      prisma,
      redis: closedRedis,
      swiggy,
      clock,
      logger,
    });

    const res = await request(downApp)
      .post("/orders")
      .set("Cookie", studentCookie("stu-redis-down"))
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(503);

    expect(res.body.code).toBe("REDIS_UNAVAILABLE");
    expect(await prisma.order.count()).toBe(0);
    closedRedis.disconnect();
  });

  it("GET /slots?hubId= returns booked/remaining and validates hubId", async () => {
    const cookie = studentCookie("stu-slots");
    await request(app)
      .post("/orders")
      .set("Cookie", cookie)
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(201);

    const okRes = await request(app)
      .get("/slots?hubId=hub-gate")
      .set("Cookie", cookie)
      .expect(200);
    expect(okRes.body).toHaveLength(1);
    expect(okRes.body[0]).toMatchObject({
      id: "hub-gate-s1",
      capacity: 10,
      booked: 1,
      remaining: 9,
    });

    const missingQuery = await request(app)
      .get("/slots")
      .set("Cookie", cookie)
      .expect(400);
    expect(missingQuery.body.code).toBe("VALIDATION_ERROR");

    const unknownHub = await request(app)
      .get("/slots?hubId=hub-missing")
      .set("Cookie", cookie)
      .expect(404);
    expect(unknownHub.body.code).toBe("HUB_NOT_FOUND");
  });

  it("T-DS-01 planBatches groups CONFIRMED orders by (hubId, slotId)", () => {
    const batches = planBatches([
      { id: "o1", hubId: "h1", slotId: "s1", status: "CONFIRMED" },
      { id: "o2", hubId: "h1", slotId: "s1", status: "CONFIRMED" },
      { id: "o3", hubId: "h1", slotId: "s1", status: "CANCELLED" },
      { id: "o4", hubId: "h2", slotId: "s2", status: "CONFIRMED" },
    ]);

    expect(batches).toEqual([
      { hubId: "h1", slotId: "s1", orderIds: ["o1", "o2"] },
      { hubId: "h2", slotId: "s2", orderIds: ["o4"] },
    ]);
  });

  it("T-DS-02 POST /dispatch/slots/:slotId/assign transitions CONFIRMED -> ASSIGNED, sets riderId, is idempotent, and rejects student", async () => {
    const stu = studentCookie("stu-ds");
    const o1 = await request(app)
      .post("/orders")
      .set("Cookie", stu)
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(201);
    const o2 = await request(app)
      .post("/orders")
      .set("Cookie", stu)
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(201);

    await request(app)
      .post("/dispatch/slots/hub-gate-s1/assign")
      .set("Cookie", stu)
      .send({ riderId: "rider-1" })
      .expect(403);

    const hub = hubCookie();
    const first = await request(app)
      .post("/dispatch/slots/hub-gate-s1/assign")
      .set("Cookie", hub)
      .send({ riderId: "rider-1" })
      .expect(200);
    expect(first.body).toEqual({ slotId: "hub-gate-s1", assignedCount: 2 });

    const ordersInDb = await prisma.order.findMany({
      where: { id: { in: [o1.body.id, o2.body.id] } },
    });
    for (const ord of ordersInDb) {
      expect(ord.status).toBe("ASSIGNED");
      expect(ord.riderId).toBe("rider-1");
    }

    // Idempotent second call
    const second = await request(app)
      .post("/dispatch/slots/hub-gate-s1/assign")
      .set("Cookie", hub)
      .send({ riderId: "rider-1" })
      .expect(200);
    expect(second.body).toEqual({ slotId: "hub-gate-s1", assignedCount: 0 });
  });

  it("compensation uses floor-at-zero decrement (never goes below 0 on Swiggy failure after key reset)", async () => {
    const resetAndFailSwiggy = {
      listRestaurants: () => swiggy.listRestaurants(),
      getRestaurant: (id: string) => swiggy.getRestaurant(id),
      setPrepWindow: (ref: string, readyBy: Date) =>
        swiggy.setPrepWindow(ref, readyBy),
      requestBatchPickup: (
        input: Parameters<typeof swiggy.requestBatchPickup>[0],
      ) => swiggy.requestBatchPickup(input),
      grantReward: (input: Parameters<typeof swiggy.grantReward>[0]) =>
        swiggy.grantReward(input),
      placeOrder: async () => {
        await redis.set(slotBookedKey("hub-gate-s1"), "0");
        const { DomainError } = await import("@campus-drop/shared");
        throw new DomainError("SWIGGY_UNAVAILABLE", "Injected failure");
      },
    };
    const testApp = createApp({
      config,
      prisma,
      redis,
      swiggy: resetAndFailSwiggy,
      clock,
      logger,
    });

    await request(testApp)
      .post("/orders")
      .set("Cookie", studentCookie("stu-comp-floor"))
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(502);

    expect(await redis.get(slotBookedKey("hub-gate-s1"))).toBe("0");
  });

  it("T-CC-07 forced compensation failure logs error, writes MetricEvent, and still rethrows original error", async () => {
    const errorCalls: unknown[][] = [];
    const spyLogger = Object.assign(Object.create(logger), {
      error: (...args: unknown[]) => {
        errorCalls.push(args);
      },
    });
    const brokenDecrRedis = new Proxy(redis, {
      get(target, prop, receiver) {
        if (prop === "decrFloorZero") {
          return async () => {
            throw new Error("Simulated Lua failure");
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    swiggy.failNext("placeOrder", "SWIGGY_UNAVAILABLE");

    const testApp = createApp({
      config,
      prisma,
      redis: brokenDecrRedis,
      swiggy,
      clock,
      logger: spyLogger,
    });

    const res = await request(testApp)
      .post("/orders")
      .set("Cookie", studentCookie("stu-cc07"))
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(502);

    expect(res.body.code).toBe("SWIGGY_UNAVAILABLE");
    expect(errorCalls.length).toBeGreaterThanOrEqual(1);
    const meta = errorCalls[0]?.[0] as Record<string, unknown>;
    expect(meta.slotId).toBe("hub-gate-s1");
    expect(typeof meta.orderId).toBe("string");

    const metric = await prisma.metricEvent.findFirst({
      where: { type: "counter_compensation_failed" },
    });
    expect(metric).not.toBeNull();
  });
});
