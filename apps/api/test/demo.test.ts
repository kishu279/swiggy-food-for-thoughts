import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { OffsetClock } from "../src/clock.js";
import { parseConfig, type AppConfig } from "../src/config.js";
import { createLogger } from "../src/logger.js";
import { createRedisClient } from "../src/redis/client.js";
import { MockSwiggyAdapter } from "../src/swiggy/mock.js";

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_test?schema=public";
const TEST_REDIS_URL = process.env.TEST_REDIS_URL || "redis://localhost:6379/1";

function makeConfig(demoControls: boolean): AppConfig {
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
    DEMO_CONTROLS: demoControls ? "true" : "false",
  });
}

describe("Demo Controls & OffsetClock", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  const logger = createLogger("silent");

  beforeAll(async () => {
    await prisma.$connect();
    await redis.connect();
  });

  afterAll(async () => {
    await redis.quit();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await redis.flushdb();
    await prisma.metricEvent.deleteMany();
    await prisma.feedback.deleteMany();
    await prisma.redirect.deleteMany();
    await prisma.riskEvent.deleteMany();
    await prisma.pickupToken.deleteMany();
    await prisma.groupMember.deleteMany();
    await prisma.order.deleteMany();
    await prisma.group.deleteMany();
    await prisma.slot.deleteMany();
    await prisma.hub.deleteMany();

    await prisma.hub.create({
      data: {
        id: "hub-demo",
        name: "Demo Hub",
        lat: 12.9716,
        lng: 77.5946,
        capacityPerSlot: 10,
        campus: {
          connectOrCreate: {
            where: { id: "campus-1" },
            create: { id: "campus-1", name: "Main Campus" },
          },
        },
      },
    });
    await prisma.slot.create({
      data: {
        id: "slot-demo-1",
        hubId: "hub-demo",
        startsAt: new Date("2026-12-06T12:00:00.000Z"),
        endsAt: new Date("2026-12-06T12:30:00.000Z"),
        capacity: 10,
      },
    });
  });

  it("T-DM-01 DEMO_CONTROLS=false returns 404; DEMO_CONTROLS=true restricts to hub and expires QR on clock advance", async () => {
    const baseTime = new Date("2026-12-06T12:15:00.000Z");
    const offApp = createApp({
      config: makeConfig(false),
      prisma,
      redis,
      swiggy,
      clock: new OffsetClock({ now: () => baseTime }),
      logger,
    });

    const hOff = await request(offApp).get("/health").expect(200);
    expect(hOff.body).toEqual({
      ok: true,
      demoControls: false,
      deployTarget: "local",
      riskTickMode: "interval",
      staffCodeRequired: false,
    });

    await request(offApp)
      .post("/demo/clock/advance")
      .send({ minutes: 10 })
      .expect(404);
    await request(offApp).post("/demo/risk/tick").expect(404);

    const onClock = new OffsetClock({ now: () => baseTime });
    const onApp = createApp({
      config: makeConfig(true),
      prisma,
      redis,
      swiggy,
      clock: onClock,
      logger,
    });

    const hOn = await request(onApp).get("/health").expect(200);
    expect(hOn.body).toEqual({
      ok: true,
      demoControls: true,
      deployTarget: "local",
      riskTickMode: "interval",
      staffCodeRequired: false,
    });

    const stuAgent = request.agent(onApp);
    await stuAgent
      .post("/auth/demo")
      .send({ role: "student", studentId: "stu-dm" })
      .expect(204);
    const riderAgent = request.agent(onApp);
    await riderAgent
      .post("/auth/demo")
      .send({ role: "rider", riderId: "rider-1" })
      .expect(204);
    const hubAgent = request.agent(onApp);
    await hubAgent.post("/auth/demo").send({ role: "hub" }).expect(204);

    // Non-hub role gets 403
    await stuAgent
      .post("/demo/clock/advance")
      .send({ minutes: 10 })
      .expect(403);
    await stuAgent.post("/demo/risk/tick").expect(403);

    const ord = await stuAgent
      .post("/orders")
      .send({ hubId: "hub-demo", slotId: "slot-demo-1", pickupMode: "HUB" })
      .expect(201);

    await hubAgent
      .post("/dispatch/slots/slot-demo-1/assign")
      .send({ riderId: "rider-1" })
      .expect(200);
    await riderAgent
      .post(`/rider/groups/${ord.body.groupId}/arrive`)
      .expect(200);
    await hubAgent.post(`/hub/orders/${ord.body.id}/ready`).expect(200);

    const qrRes = await stuAgent.get(`/orders/${ord.body.id}/qr`).expect(200);

    // QR expires at 12:45; currently 12:15 -> advance 35m -> 12:50 -> 410 TOKEN_EXPIRED
    await hubAgent
      .post("/demo/clock/advance")
      .send({ minutes: 35 })
      .expect(200);

    const scanRes = await hubAgent
      .post("/hub/scan")
      .send({ token: qrRes.body.token })
      .expect(410);
    expect(scanRes.body.code).toBe("TOKEN_EXPIRED");
  });
});
