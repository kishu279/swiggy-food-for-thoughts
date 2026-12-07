import { ORDER_STATUSES } from "@campus-drop/shared";
import { PrismaPg } from "@prisma/adapter-pg";
import { $Enums, PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseConfig, type AppConfig } from "../src/config.js";
import { applyTransition } from "../src/domain/transitions.js";
import { createLogger } from "../src/logger.js";
import { createRedisClient } from "../src/redis/client.js";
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
    REDIS_URL: "redis://localhost:6379",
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

describe("Orders API & Enum Contracts", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  const fixedNow = new Date("2026-12-06T11:30:00.000Z");
  const clock = { now: () => fixedNow };
  const config = makeTestConfig({ REDIS_URL: TEST_REDIS_URL });
  const logger = createLogger("silent");
  const app = createApp({ config, prisma, redis, swiggy, clock, logger });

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
    await prisma.slot.createMany({
      data: [
        {
          id: "hub-gate-s1",
          hubId: "hub-gate",
          startsAt: new Date("2026-12-06T12:00:00.000Z"),
          endsAt: new Date("2026-12-06T12:30:00.000Z"),
          capacity: 20,
        },
        {
          id: "hub-hostel-s1",
          hubId: "hub-hostel",
          startsAt: new Date("2026-12-06T12:00:00.000Z"),
          endsAt: new Date("2026-12-06T12:30:00.000Z"),
          capacity: 15,
        },
      ],
    });
  });

  it("U-SH-01 Prisma OrderStatus enum values equal shared ORDER_STATUSES", () => {
    const prismaValues = Object.values($Enums.OrderStatus).sort();
    const sharedValues = [...ORDER_STATUSES].sort();
    expect(prismaValues).toEqual(sharedValues);
  });

  it("T-API-01 POST /orders with valid hub and slot -> 201 CONFIRMED with swiggyOrderRef and MetricEvent", async () => {
    const agent = request.agent(app);
    await agent
      .post("/auth/demo")
      .send({ role: "student", studentId: "stu-1" })
      .expect(204);

    const hubsRes = await agent.get("/hubs").expect(200);
    expect(hubsRes.body).toHaveLength(2);

    const res = await agent
      .post("/orders")
      .send({
        hubId: "hub-gate",
        slotId: "hub-gate-s1",
        pickupMode: "HUB",
        restaurantId: "rest-1",
      })
      .expect(201);

    expect(res.body.status).toBe("CONFIRMED");
    expect(res.body.swiggyOrderRef).toMatch(/^SWG-000001-rest-1$/);
    expect(res.body.holdUntil).toBe("2026-12-06T12:45:00.000Z");

    const metric = await prisma.metricEvent.findFirst({
      where: { orderId: res.body.id, type: "order_created" },
    });
    expect(metric).not.toBeNull();

    // Owner student can read order
    const getRes = await agent.get(`/orders/${res.body.id}`).expect(200);
    expect(getRes.body.id).toBe(res.body.id);

    // Different student gets 404 ORDER_NOT_FOUND
    const otherAgent = request.agent(app);
    await otherAgent
      .post("/auth/demo")
      .send({ role: "student", studentId: "stu-2" })
      .expect(204);
    const otherRes = await otherAgent.get(`/orders/${res.body.id}`).expect(404);
    expect(otherRes.body).toEqual({
      code: "ORDER_NOT_FOUND",
      message: expect.any(String),
    });

    // Hub role can read any order
    const hubAgent = request.agent(app);
    await hubAgent.post("/auth/demo").send({ role: "hub" }).expect(204);
    await hubAgent.get(`/orders/${res.body.id}`).expect(200);
  });

  it("T-API-02 unknown hub -> 404 HUB_NOT_FOUND; slot not in hub -> 400 SLOT_HUB_MISMATCH; DOOR -> 400 PICKUP_MODE_UNSUPPORTED", async () => {
    const agent = request.agent(app);
    await agent
      .post("/auth/demo")
      .send({ role: "student", studentId: "stu-1" })
      .expect(204);

    const unknownHub = await agent
      .post("/orders")
      .send({ hubId: "hub-missing", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(404);
    expect(unknownHub.body).toEqual({
      code: "HUB_NOT_FOUND",
      message: expect.any(String),
    });

    const mismatch = await agent
      .post("/orders")
      .send({
        hubId: "hub-gate",
        slotId: "hub-hostel-s1",
        pickupMode: "HUB",
      })
      .expect(400);
    expect(mismatch.body).toEqual({
      code: "SLOT_HUB_MISMATCH",
      message: expect.any(String),
    });

    const doorRes = await agent
      .post("/orders")
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "DOOR" })
      .expect(400);
    expect(doorRes.body).toEqual({
      code: "PICKUP_MODE_UNSUPPORTED",
      message: expect.any(String),
    });
  });

  it("T-API-03 malformed body -> 400 VALIDATION_ERROR without stack trace; auth & 404 checks", async () => {
    // Unauthenticated
    const unauth = await request(app).get("/hubs").expect(401);
    expect(unauth.body).toEqual({
      code: "UNAUTHENTICATED",
      message: expect.any(String),
    });

    // Wrong role
    const riderAgent = request.agent(app);
    await riderAgent
      .post("/auth/demo")
      .send({ role: "rider", riderId: "rider-1" })
      .expect(204);
    const forbid = await riderAgent.get("/hubs").expect(403);
    expect(forbid.body).toEqual({
      code: "FORBIDDEN",
      message: expect.any(String),
    });

    // Malformed body
    const studentAgent = request.agent(app);
    await studentAgent
      .post("/auth/demo")
      .send({ role: "student", studentId: "stu-1" })
      .expect(204);
    const badBody = await studentAgent
      .post("/orders")
      .send({ hubId: "" })
      .expect(400);
    expect(badBody.body).toEqual({
      code: "VALIDATION_ERROR",
      message: expect.stringContaining("hubId"),
    });
    expect(badBody.body).not.toHaveProperty("stack");

    // Unknown route
    const notFound = await studentAgent.get("/does-not-exist").expect(404);
    expect(notFound.body).toEqual({
      code: "NOT_FOUND",
      message: "Route not found",
    });
  });

  it("T-API-04 SwiggyPort failure -> 502 SWIGGY_UNAVAILABLE and zero Order rows", async () => {
    const agent = request.agent(app);
    await agent
      .post("/auth/demo")
      .send({ role: "student", studentId: "stu-1" })
      .expect(204);

    swiggy.failNext("placeOrder", "SWIGGY_UNAVAILABLE");

    const res = await agent
      .post("/orders")
      .send({
        hubId: "hub-gate",
        slotId: "hub-gate-s1",
        pickupMode: "HUB",
      })
      .expect(502);

    expect(res.body).toEqual({
      code: "SWIGGY_UNAVAILABLE",
      message: expect.any(String),
    });

    const count = await prisma.order.count();
    expect(count).toBe(0);
  });

  it("Startup & config guards: SWIGGY_ADAPTER=mcp throws NOT_SUPPORTED and invalid env fails fast", () => {
    expect(() =>
      createApp({
        config: makeTestConfig({ SWIGGY_ADAPTER: "mcp" }),
        prisma,
        redis,
        swiggy,
        clock,
        logger,
      }),
    ).toThrowError(/not verified or supported/i);

    expect(() => parseConfig({ PORT: "not-a-number" })).toThrowError(
      /Invalid environment configuration/,
    );
  });

  it("applyTransition CAS: two concurrent transitions from same state yield exactly one success", async () => {
    const agent = request.agent(app);
    await agent
      .post("/auth/demo")
      .send({ role: "student", studentId: "stu-cas" })
      .expect(204);

    const created = await agent
      .post("/orders")
      .send({ hubId: "hub-gate", slotId: "hub-gate-s1", pickupMode: "HUB" })
      .expect(201);

    const snapshot = {
      id: created.body.id as string,
      status: "CONFIRMED" as const,
    };

    const results = await Promise.allSettled([
      prisma.$transaction((tx) =>
        applyTransition(tx, snapshot, "cancel", { now: fixedNow }),
      ),
      prisma.$transaction((tx) =>
        applyTransition(tx, snapshot, "cancel", { now: fixedNow }),
      ),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
  });
});
