import { deriveGroupStatus, type OrderStatus } from "@campus-drop/shared";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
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
    ANTHROPIC_API_KEY: "",
    AI_TIMEOUT_MS: "2000",
    RISK_JOB_INTERVAL_MS: "30000",
  });
}

describe("Groups & Student Orders API", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  const fixedNow = new Date("2026-12-06T11:30:00.000Z");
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
        id: "hub-alpha",
        name: "Alpha Hub",
        lat: 12.9716,
        lng: 77.5946,
        capacityPerSlot: 20,
        campus: {
          connectOrCreate: {
            where: { id: "campus-1" },
            create: { id: "campus-1", name: "Main Campus" },
          },
        },
      },
    });
    await prisma.slot.createMany({
      data: [
        {
          id: "slot-1",
          hubId: "hub-alpha",
          startsAt: new Date("2026-12-06T12:00:00.000Z"),
          endsAt: new Date("2026-12-06T12:30:00.000Z"),
          capacity: 10,
        },
        {
          id: "slot-2",
          hubId: "hub-alpha",
          startsAt: new Date("2026-12-06T12:30:00.000Z"),
          endsAt: new Date("2026-12-06T13:00:00.000Z"),
          capacity: 10,
        },
      ],
    });
  });

  async function loginAs(
    role: "student" | "hub" | "rider",
    studentId?: string,
  ): Promise<string[]> {
    const res = await request(app)
      .post("/auth/demo")
      .send(role === "student" ? { role, studentId } : { role })
      .expect(204);
    const cookie = res.headers["set-cookie"];
    return Array.isArray(cookie) ? cookie : cookie ? [cookie] : [];
  }

  it("T-GR-01 auto-groups orders for same (hubId, slotId) and isolates different slots", async () => {
    const stu1 = await loginAs("student", "stu-1");
    const stu2 = await loginAs("student", "stu-2");
    const stu3 = await loginAs("student", "stu-3");

    const o1 = await request(app)
      .post("/orders")
      .set("Cookie", stu1)
      .send({
        hubId: "hub-alpha",
        slotId: "slot-1",
        pickupMode: "HUB",
        swiggyOrderRef: "SWG-GR-1",
      })
      .expect(201);

    const o2 = await request(app)
      .post("/orders")
      .set("Cookie", stu2)
      .send({
        hubId: "hub-alpha",
        slotId: "slot-1",
        pickupMode: "HUB",
        swiggyOrderRef: "SWG-GR-2",
      })
      .expect(201);

    const o3 = await request(app)
      .post("/orders")
      .set("Cookie", stu3)
      .send({
        hubId: "hub-alpha",
        slotId: "slot-2",
        pickupMode: "HUB",
        swiggyOrderRef: "SWG-GR-3",
      })
      .expect(201);

    const g1Id = o1.body.groupId as string;
    const g2Id = o2.body.groupId as string;
    const g3Id = o3.body.groupId as string;

    expect(g1Id).toBeTruthy();
    expect(g2Id).toBe(g1Id);
    expect(g3Id).not.toBe(g1Id);

    const groupRes = await request(app)
      .get(`/groups/${g1Id}`)
      .set("Cookie", stu1)
      .expect(200);

    expect(groupRes.body.memberCount).toBe(2);
    expect(groupRes.body.optedInCount).toBe(0);
    expect(groupRes.body.status).toBe("FORMING");
  });

  it("T-GR-02 POST /groups/:id/join opts in idempotently and rejects non-owner student", async () => {
    const stu1 = await loginAs("student", "stu-1");
    const stu2 = await loginAs("student", "stu-2");

    const o1 = await request(app)
      .post("/orders")
      .set("Cookie", stu1)
      .send({
        hubId: "hub-alpha",
        slotId: "slot-1",
        pickupMode: "HUB",
        swiggyOrderRef: "SWG-OPT-1",
      })
      .expect(201);

    const groupId = o1.body.groupId as string;
    const orderId = o1.body.id as string;

    const optInRes = await request(app)
      .post(`/groups/${groupId}/join`)
      .set("Cookie", stu1)
      .send({ orderId })
      .expect(200);
    expect(optInRes.body.optedInCount).toBe(1);

    const forbiddenRes = await request(app)
      .post(`/groups/${groupId}/join`)
      .set("Cookie", stu2)
      .send({ orderId })
      .expect(403);
    expect(forbiddenRes.body.code).toBe("FORBIDDEN");

    const idempotentRes = await request(app)
      .post(`/groups/${groupId}/join`)
      .set("Cookie", stu1)
      .send({ orderId })
      .expect(200);
    expect(idempotentRes.body.optedInCount).toBe(1);
  });

  it("T-GR-03 group status follows dispatch and cancel; GET /orders scopes to student", async () => {
    const stu1 = await loginAs("student", "stu-1");
    const stu2 = await loginAs("student", "stu-2");
    const hub = await loginAs("hub");

    const o1 = await request(app)
      .post("/orders")
      .set("Cookie", stu1)
      .send({
        hubId: "hub-alpha",
        slotId: "slot-1",
        pickupMode: "HUB",
        swiggyOrderRef: "SWG-ST-1",
      })
      .expect(201);

    const o2 = await request(app)
      .post("/orders")
      .set("Cookie", stu2)
      .send({
        hubId: "hub-alpha",
        slotId: "slot-2",
        pickupMode: "HUB",
        swiggyOrderRef: "SWG-ST-2",
      })
      .expect(201);

    const list1 = await request(app)
      .get("/orders")
      .set("Cookie", stu1)
      .expect(200);
    expect(list1.body).toHaveLength(1);
    expect(list1.body[0].id).toBe(o1.body.id);

    await request(app).get("/orders").set("Cookie", hub).expect(403);

    const groupId = o1.body.groupId as string;
    await request(app)
      .post("/dispatch/slots/slot-1/assign")
      .set("Cookie", hub)
      .send({ riderId: "rider-9" })
      .expect(200);

    const assignedGroup = await request(app)
      .get(`/groups/${groupId}`)
      .set("Cookie", stu1)
      .expect(200);
    expect(assignedGroup.body.status).toBe("ASSIGNED");

    // Cancel o2 (the sole order in slot-2's group) -> group becomes CLOSED
    const group2Id = o2.body.groupId as string;
    await request(app)
      .post(`/orders/${o2.body.id}/cancel`)
      .set("Cookie", stu2)
      .expect(200);

    const closedGroup = await request(app)
      .get(`/groups/${group2Id}`)
      .set("Cookie", stu2)
      .expect(200);
    expect(closedGroup.body.status).toBe("CLOSED");
    expect(closedGroup.body.memberCount).toBe(0);
  });

  it("T-GR-04 concurrent transitions on different members leave Group.status == deriveGroupStatus(members)", async () => {
    const cookies = await Promise.all(
      Array.from({ length: 8 }, (_, i) => loginAs("student", `stu-c-${i}`)),
    );

    const created = await Promise.all(
      cookies.map((cookie, i) =>
        request(app)
          .post("/orders")
          .set("Cookie", cookie)
          .send({
            hubId: "hub-alpha",
            slotId: "slot-1",
            pickupMode: "HUB",
            swiggyOrderRef: `SWG-CONC-${i}`,
          })
          .expect(201),
      ),
    );

    const groupId = created[0]!.body.groupId as string;

    // Run 8 concurrent transitions on distinct members (4 cancel, 4 assign)
    await Promise.all(
      created.map((res, i) => {
        const orderId = res.body.id as string;
        if (i < 4) {
          return request(app)
            .post(`/orders/${orderId}/cancel`)
            .set("Cookie", cookies[i]!)
            .expect(200);
        }
        return prisma.$transaction((tx) =>
          applyTransition(
            tx,
            { id: orderId, status: "CONFIRMED" },
            "assign",
            { now: fixedNow },
            { riderId: "rider-conc" },
          ),
        );
      }),
    );

    const group = await prisma.group.findUniqueOrThrow({
      where: { id: groupId },
      include: { orders: { select: { status: true } } },
    });
    const expected = deriveGroupStatus(
      group.orders.map((o) => o.status as OrderStatus),
    );
    expect(group.status).toBe(expected);
    expect(group.status).toBe("ASSIGNED");
  });
});
