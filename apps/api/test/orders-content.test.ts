import { OrderDtoSchema } from "@campus-drop/shared";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseConfig, type AppConfig } from "../src/config.js";
import { applyTransition } from "../src/domain/transitions.js";
import { createLogger } from "../src/logger.js";
import { createRedisClient } from "../src/redis/client.js";
import { redirectOrder } from "../src/risk/redirect.js";
import { MockSwiggyAdapter } from "../src/swiggy/mock.js";

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_test?schema=public";
const TEST_REDIS_URL = process.env.TEST_REDIS_URL || "redis://localhost:6379/1";

function makeTestConfig(): AppConfig {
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
    AI_TIMEOUT_MS: "2000",
    RISK_JOB_INTERVAL_MS: "30000",
    DEMO_CONTROLS: "false",
  });
}

describe("Order Content, Anonymous Group & Logout Contracts", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  const fixedNow = new Date("2026-12-09T06:00:00.000Z");
  const clock = { now: () => fixedNow };
  const config = makeTestConfig();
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
          name: "Hostel Block A",
          lat: 12.9725,
          lng: 77.5955,
          capacityPerSlot: 20,
        },
      ],
    });
    await prisma.slot.createMany({
      data: [
        {
          id: "slot-1",
          hubId: "hub-gate",
          startsAt: new Date("2026-12-09T06:30:00.000Z"),
          endsAt: new Date("2026-12-09T06:50:00.000Z"),
          capacity: 20,
        },
        {
          id: "slot-2",
          hubId: "hub-hostel",
          startsAt: new Date("2026-12-09T06:30:00.000Z"),
          endsAt: new Date("2026-12-09T06:50:00.000Z"),
          capacity: 20,
        },
      ],
    });
  });

  async function loginAs(role: "student" | "hub", id = "stu-1") {
    const body = role === "student" ? { role, studentId: id } : { role };
    const res = await request(app).post("/auth/demo").send(body).expect(204);
    const cookie = res.headers["set-cookie"]?.[0];
    if (!cookie) throw new Error("Missing session cookie");
    return cookie.split(";")[0]!;
  }

  it("T-OC-01 order items server-side total, strict validation, snapshot immutability, and failure safety", async () => {
    await request(app).get("/restaurants").expect(401);
    const stuCookie = await loginAs("student", "stu-1");

    const catalogRes = await request(app)
      .get("/restaurants")
      .set("Cookie", stuCookie)
      .expect(200);
    expect(catalogRes.body).toHaveLength(5);

    const rest = catalogRes.body[0] as {
      id: string;
      name: string;
      items: Array<{
        id: string;
        name: string;
        priceMinor: number;
        veg: boolean;
      }>;
    };
    const itemA = rest.items[0]!;
    const itemB = rest.items[1]!;

    // Valid order with items
    const created = await request(app)
      .post("/orders")
      .set("Cookie", stuCookie)
      .send({
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        items: [
          { itemId: itemA.id, qty: 2 },
          { itemId: itemB.id, qty: 1 },
        ],
      })
      .expect(201);

    const expectedTotal = itemA.priceMinor * 2 + itemB.priceMinor;
    const parsed = OrderDtoSchema.parse(created.body);
    expect(parsed.totalMinor).toBe(expectedTotal);
    expect(parsed.restaurantId).toBe(rest.id);
    expect(parsed.restaurantName).toBe(rest.name);
    expect(parsed.hubName).toBe("Main Gate Hub");
    expect(parsed.redirect).toBeNull();
    expect(parsed.items).toEqual([
      {
        itemId: itemA.id,
        name: itemA.name,
        priceMinor: itemA.priceMinor,
        qty: 2,
        veg: itemA.veg,
      },
      {
        itemId: itemB.id,
        name: itemB.name,
        priceMinor: itemB.priceMinor,
        qty: 1,
        veg: itemB.veg,
      },
    ]);

    // Client price tampering rejected by strict zod
    const tamperedRoot = await request(app)
      .post("/orders")
      .set("Cookie", stuCookie)
      .send({
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        totalMinor: 100,
        items: [{ itemId: itemA.id, qty: 1 }],
      })
      .expect(400);
    expect(tamperedRoot.body.code).toBe("VALIDATION_ERROR");

    const tamperedItem = await request(app)
      .post("/orders")
      .set("Cookie", stuCookie)
      .send({
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        items: [{ itemId: itemA.id, qty: 1, priceMinor: 100 }],
      })
      .expect(400);
    expect(tamperedItem.body.code).toBe("VALIDATION_ERROR");

    // Unknown restaurant -> 404 RESTAURANT_NOT_FOUND
    const badRest = await request(app)
      .post("/orders")
      .set("Cookie", stuCookie)
      .send({
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: "rest-does-not-exist",
        items: [{ itemId: itemA.id, qty: 1 }],
      })
      .expect(404);
    expect(badRest.body.code).toBe("RESTAURANT_NOT_FOUND");

    // All INVALID_ITEMS cases -> 400 INVALID_ITEMS
    const otherRestItem = catalogRes.body[1].items[0].id as string;
    const nineItems = Array.from({ length: 9 }, (_, i) => ({
      itemId: `fake-item-${i}`,
      qty: 1,
    }));
    const overTwentyQty = [
      { itemId: itemA.id, qty: 8 },
      { itemId: itemB.id, qty: 8 },
      { itemId: rest.items[2]!.id, qty: 5 },
    ];

    const invalidCases: Array<Record<string, unknown>> = [
      {
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        items: [{ itemId: itemA.id, qty: 1 }],
      },
      {
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        items: [],
      },
      {
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        items: [{ itemId: "unknown-item", qty: 1 }],
      },
      {
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        items: [{ itemId: otherRestItem, qty: 1 }],
      },
      {
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        items: [{ itemId: itemA.id, qty: 0 }],
      },
      {
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        items: [{ itemId: itemA.id, qty: 11 }],
      },
      {
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        items: nineItems,
      },
      {
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        items: overTwentyQty,
      },
    ];

    for (const payload of invalidCases) {
      const bad = await request(app)
        .post("/orders")
        .set("Cookie", stuCookie)
        .send(payload)
        .expect(400);
      expect(bad.body.code).toBe("INVALID_ITEMS");
    }

    // Legacy itemless body still works
    const legacy = await request(app)
      .post("/orders")
      .set("Cookie", stuCookie)
      .send({ hubId: "hub-gate", slotId: "slot-1", pickupMode: "HUB" })
      .expect(201);
    expect(legacy.body.items).toEqual([]);
    expect(legacy.body.totalMinor).toBeNull();

    // Snapshot remains immutable after catalog price change
    swiggy.updateItemPriceForTest(rest.id, itemA.id, itemA.priceMinor + 5000);
    const fetchedAfterPriceChange = await request(app)
      .get(`/orders/${parsed.id}`)
      .set("Cookie", stuCookie)
      .expect(200);
    expect(fetchedAfterPriceChange.body.totalMinor).toBe(expectedTotal);
    expect(fetchedAfterPriceChange.body.items[0].priceMinor).toBe(
      itemA.priceMinor,
    );

    // Swiggy failure leaves DB order count & slot counter unchanged
    const countBefore = await prisma.order.count();
    const bookedBefore = await redis.get("slot:slot-1:booked");
    swiggy.failNext("placeOrder", "SWIGGY_UNAVAILABLE");
    await request(app)
      .post("/orders")
      .set("Cookie", stuCookie)
      .send({
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        items: [{ itemId: itemA.id, qty: 1 }],
      })
      .expect(502);
    expect(await prisma.order.count()).toBe(countBefore);
    expect(await redis.get("slot:slot-1:booked")).toBe(bookedBefore);
  });

  it("T-OC-02 order detail includes items and redirect info for owner only", async () => {
    const stu1 = await loginAs("student", "stu-1");
    const stu2 = await loginAs("student", "stu-2");

    const catalogRes = await request(app)
      .get("/restaurants")
      .set("Cookie", stu1)
      .expect(200);
    const rest = catalogRes.body[0];

    const created = await request(app)
      .post("/orders")
      .set("Cookie", stu1)
      .send({
        hubId: "hub-gate",
        slotId: "slot-1",
        pickupMode: "HUB",
        restaurantId: rest.id,
        items: [{ itemId: rest.items[0].id, qty: 1 }],
      })
      .expect(201);

    const orderId = created.body.id as string;

    // Non-owner student gets 404
    const outsider = await request(app)
      .get(`/orders/${orderId}`)
      .set("Cookie", stu2)
      .expect(404);
    expect(outsider.body.code).toBe("ORDER_NOT_FOUND");

    // Transition to READY and redirect
    await prisma.$transaction(async (tx) => {
      await applyTransition(
        tx,
        { id: orderId, status: "CONFIRMED" },
        "assign",
        {
          now: fixedNow,
        },
      );
      await applyTransition(
        tx,
        { id: orderId, status: "ASSIGNED" },
        "arrive_hub",
        { now: fixedNow },
      );
      await applyTransition(
        tx,
        { id: orderId, status: "AT_HUB" },
        "mark_ready",
        {
          now: fixedNow,
        },
      );
    });

    const redirectAt = new Date("2026-12-09T06:45:00.000Z");
    const redirResult = await redirectOrder(
      {
        prisma,
        redis,
        clock: { now: () => redirectAt },
        config,
        logger,
      },
      {
        orderId,
        candidates: [
          {
            hubId: "hub-hostel",
            hubName: "Hostel Block A",
            slotId: "slot-2",
            slotStartsAt: new Date("2026-12-09T06:30:00.000Z"),
            slotEndsAt: new Date("2026-12-09T06:50:00.000Z"),
            capacity: 20,
            distanceKm: 0.14,
          },
        ],
        score: 0.8,
        factors: { latenessMinutes: 15 },
        message: "Moved to Hostel Block A",
      },
    );
    expect(redirResult.outcome).toBe("REDIRECTED");

    const detail = await request(app)
      .get(`/orders/${orderId}`)
      .set("Cookie", stu1)
      .expect(200);
    const parsed = OrderDtoSchema.parse(detail.body);
    expect(parsed.restaurantName).toBe(rest.name);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.hubName).toBe("Hostel Block A");
    expect(parsed.redirect).toEqual({
      fromHubName: "Main Gate Hub",
      fromSlotStartsAt: "2026-12-09T06:30:00.000Z",
      toHubName: "Hostel Block A",
      toSlotStartsAt: "2026-12-09T06:30:00.000Z",
      at: "2026-12-09T06:45:00.000Z",
    });
  });

  it("T-OC-03 student GET /groups/:id exposes only anonymous counts and status", async () => {
    const stu1 = await loginAs("student", "stu-secret-1");
    const stu2 = await loginAs("student", "stu-secret-2");

    const o1 = await request(app)
      .post("/orders")
      .set("Cookie", stu1)
      .send({ hubId: "hub-gate", slotId: "slot-1", pickupMode: "HUB" })
      .expect(201);
    const o2 = await request(app)
      .post("/orders")
      .set("Cookie", stu2)
      .send({ hubId: "hub-gate", slotId: "slot-1", pickupMode: "HUB" })
      .expect(201);

    const groupRes = await request(app)
      .get(`/groups/${o1.body.groupId}`)
      .set("Cookie", stu1)
      .expect(200);
    expect(groupRes.body).toEqual({
      id: o1.body.groupId,
      hubId: "hub-gate",
      slotId: "slot-1",
      status: "FORMING",
      memberCount: 2,
      optedInCount: 0,
    });
    const serialized = JSON.stringify(groupRes.body);
    expect(serialized).not.toContain("stu-secret-2");
    expect(serialized).not.toContain(o2.body.id as string);
  });

  it("T-OC-04 POST /auth/logout clears session cookie and rejects later calls with 401", async () => {
    const agent = request.agent(app);
    await agent
      .post("/auth/demo")
      .send({ role: "student", studentId: "stu-1" })
      .expect(204);
    await agent.get("/restaurants").expect(200);

    const logoutRes = await agent.post("/auth/logout").expect(204);
    const setCookieHeader = logoutRes.headers["set-cookie"]?.[0] ?? "";
    expect(setCookieHeader).toContain("cd_session=;");

    const afterLogout = await agent.get("/restaurants").expect(401);
    expect(afterLogout.body.code).toBe("UNAUTHENTICATED");
  });
});
