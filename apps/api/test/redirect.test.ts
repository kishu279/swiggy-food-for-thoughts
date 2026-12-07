import type { AddressInfo } from "node:net";
import {
  type GroupUpdatedPayload,
  GroupUpdatedPayloadSchema,
  type OrderStatusPayload,
  OrderStatusPayloadSchema,
  type RiskRedirectPayload,
  RiskRedirectPayloadSchema,
  SOCKET_EVENTS,
} from "@campus-drop/shared";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { io as createClient, type Socket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseConfig, type AppConfig } from "../src/config.js";
import { createAppWithRealtime } from "../src/index.js";
import { createLogger } from "../src/logger.js";
import { createRedisClient, slotBookedKey } from "../src/redis/client.js";
import type { RiskParams } from "../src/risk/params.js";
import { pickRedirectTargets, redirectOrder } from "../src/risk/redirect.js";
import { runRiskTick } from "../src/risk/tick.js";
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
  });
}

const TEST_PARAMS: RiskParams = {
  W: { lateness: 0.55, noShow: 0.25, congestion: 0.2 },
  LATE_CAP_MIN: 30,
  MIN_HISTORY: 3,
  T_WARN: 0.35,
  T_REDIRECT: 0.65,
  EXTEND_HOLD_MINUTES: 10,
  REDIRECT_LOOKAHEAD_MINUTES: 45,
  RISK_COOLDOWN_MINUTES: 10,
};

function cookiePair(setCookieHeader: string[] | string | undefined): string {
  const first = Array.isArray(setCookieHeader)
    ? setCookieHeader[0]
    : setCookieHeader;
  if (!first) throw new Error("Expected set-cookie header");
  return first.split(";")[0] ?? first;
}

describe("Redirect Target Choice, Execution & Races", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  let currentNow = new Date("2026-12-06T12:00:00.000Z");
  const clock = { now: () => currentNow };
  const config = makeTestConfig();
  const logger = createLogger("silent");

  let baseUrl = "";
  let eventBus: Awaited<
    ReturnType<typeof createAppWithRealtime>
  >["realtime"]["eventBus"];
  let closeServer: () => Promise<void> = async () => undefined;

  beforeAll(async () => {
    await prisma.$connect();
    await redis.connect();
    const { httpServer, realtime } = await createAppWithRealtime({
      config,
      prisma,
      redis,
      swiggy,
      clock,
      logger,
    });
    eventBus = realtime.eventBus;
    await new Promise<void>((resolveListen) => {
      httpServer.listen(0, "127.0.0.1", () => resolveListen());
    });
    const address = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    closeServer = async () => {
      await realtime.close();
      await new Promise<void>((resolveClose) =>
        httpServer.close(() => resolveClose()),
      );
    };
  });

  afterAll(async () => {
    await closeServer();
    await redis.quit();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    currentNow = new Date("2026-12-06T12:00:00.000Z");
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

    const campus = {
      connectOrCreate: {
        where: { id: "campus-1" },
        create: { id: "campus-1", name: "Main Campus" },
      },
    };
    await prisma.hub.create({
      data: {
        id: "hub-a",
        name: "Hub A",
        lat: 12.9716,
        lng: 77.5946,
        capacityPerSlot: 25,
        campus,
      },
    });
    await prisma.hub.create({
      data: {
        id: "hub-b",
        name: "Hub B",
        lat: 12.972,
        lng: 77.595,
        capacityPerSlot: 5,
        campus,
      },
    });

    await prisma.slot.createMany({
      data: [
        {
          id: "slot-hist",
          hubId: "hub-a",
          startsAt: new Date("2026-12-06T10:30:00.000Z"),
          endsAt: new Date("2026-12-06T11:00:00.000Z"),
          capacity: 25,
        },
        {
          id: "slot-a-1",
          hubId: "hub-a",
          startsAt: new Date("2026-12-06T12:00:00.000Z"),
          endsAt: new Date("2026-12-06T12:30:00.000Z"),
          capacity: 25,
        },
        {
          id: "slot-b-1",
          hubId: "hub-b",
          startsAt: new Date("2026-12-06T12:15:00.000Z"),
          endsAt: new Date("2026-12-06T13:00:00.000Z"),
          capacity: 5,
        },
      ],
    });
  });

  async function loginCookie(
    role: "student" | "hub" | "rider",
    id?: string,
  ): Promise<string> {
    const body =
      role === "student"
        ? { role, studentId: id ?? "stu-1" }
        : role === "rider"
          ? { role, riderId: id ?? "rider-1" }
          : { role };
    const res = await request(baseUrl)
      .post("/auth/demo")
      .send(body)
      .expect(204);
    return cookiePair(res.headers["set-cookie"]);
  }

  async function createReadyOrder(studentId: string): Promise<{
    orderId: string;
    groupId: string;
    token: string;
    stuCookie: string;
    riderCookie: string;
    hubCookie: string;
  }> {
    const stuCookie = await loginCookie("student", studentId);
    const riderCookie = await loginCookie("rider", "rider-1");
    const hubCookie = await loginCookie("hub");

    const o = await request(baseUrl)
      .post("/orders")
      .set("Cookie", stuCookie)
      .send({ hubId: "hub-a", slotId: "slot-a-1", pickupMode: "HUB" })
      .expect(201);
    const orderId = o.body.id as string;
    const groupId = o.body.groupId as string;

    await request(baseUrl)
      .post("/dispatch/slots/slot-a-1/assign")
      .set("Cookie", hubCookie)
      .send({ riderId: "rider-1" })
      .expect(200);

    await request(baseUrl)
      .post(`/rider/groups/${groupId}/arrive`)
      .set("Cookie", riderCookie)
      .expect(200);

    await request(baseUrl)
      .post(`/hub/orders/${orderId}/ready`)
      .set("Cookie", hubCookie)
      .expect(200);

    const qrRes = await request(baseUrl)
      .get(`/orders/${orderId}/qr`)
      .set("Cookie", stuCookie)
      .expect(200);

    return {
      orderId,
      groupId,
      token: qrRes.body.token as string,
      stuCookie,
      riderCookie,
      hubCookie,
    };
  }

  async function seedFailedHistory(studentId: string, count = 3) {
    for (let i = 0; i < count; i++) {
      await prisma.order.create({
        data: {
          id: `hist-${studentId}-${i}`,
          studentId,
          hubId: "hub-a",
          slotId: "slot-hist",
          pickupMode: "HUB",
          status: "FAILED_PICKUP",
          swiggyOrderRef: `SWG-HIST-${i}`,
          holdUntil: new Date("2026-12-06T11:00:00.000Z"),
        },
      });
    }
  }

  it("T-RK-03 >= T_REDIRECT moves READY -> REDIRECTED, updates counters/groups/events, blocks old QR, allows new QR", async () => {
    await seedFailedHistory("stu-red", 3);
    const {
      orderId,
      groupId: sourceGroupId,
      token: oldToken,
      stuCookie,
      riderCookie,
      hubCookie,
    } = await createReadyOrder("stu-red");

    const socket: Socket = await new Promise((resolveSocket, reject) => {
      const s = createClient(baseUrl, {
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
        extraHeaders: { cookie: stuCookie },
      });
      s.once("connect", () => resolveSocket(s));
      s.once("connect_error", reject);
    });

    try {
      await new Promise<void>((resJoin, rejJoin) => {
        socket.emit(
          SOCKET_EVENTS.ROOM_JOIN,
          { room: `order:${orderId}` },
          (ack: { ok: boolean }) => (ack.ok ? resJoin() : rejJoin()),
        );
      });
      await new Promise<void>((resJoin, rejJoin) => {
        socket.emit(
          SOCKET_EVENTS.ROOM_JOIN,
          { room: `group:${sourceGroupId}` },
          (ack: { ok: boolean }) => (ack.ok ? resJoin() : rejJoin()),
        );
      });

      const orderEvents: OrderStatusPayload[] = [];
      const groupEvents: GroupUpdatedPayload[] = [];
      const riskEvents: RiskRedirectPayload[] = [];
      socket.on(SOCKET_EVENTS.ORDER_STATUS, (raw: unknown) => {
        const p = OrderStatusPayloadSchema.safeParse(raw);
        if (p.success) orderEvents.push(p.data);
      });
      socket.on(SOCKET_EVENTS.GROUP_UPDATED, (raw: unknown) => {
        const p = GroupUpdatedPayloadSchema.safeParse(raw);
        if (p.success) groupEvents.push(p.data);
      });
      socket.on(SOCKET_EVENTS.RISK_REDIRECT, (raw: unknown) => {
        const p = RiskRedirectPayloadSchema.safeParse(raw);
        if (p.success) riskEvents.push(p.data);
      });

      // Advance to 12:25 -> lateness=25m, noShow=1.0 -> risk >= 0.70 >= 0.65 (still < holdUntil 12:45)
      currentNow = new Date("2026-12-06T12:25:00.000Z");
      const tick = await runRiskTick({
        prisma,
        redis,
        config,
        clock,
        logger,
        eventBus,
        params: TEST_PARAMS,
      });
      expect(tick.redirectedCount).toBe(1);

      const updatedOrder = await prisma.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      expect(updatedOrder.status).toBe("REDIRECTED");
      expect(updatedOrder.hubId).toBe("hub-b");
      expect(updatedOrder.slotId).toBe("slot-b-1");
      expect(updatedOrder.groupId).not.toBe(sourceGroupId);
      expect(updatedOrder.holdUntil.toISOString()).toBe(
        "2026-12-06T13:15:00.000Z",
      );

      const targetGroupId = updatedOrder.groupId!;
      const redRow = await prisma.redirect.findFirst({ where: { orderId } });
      expect(redRow).not.toBeNull();
      expect(redRow?.fromHubId).toBe("hub-a");
      expect(redRow?.toHubId).toBe("hub-b");

      const member = await prisma.groupMember.findUniqueOrThrow({
        where: { orderId },
      });
      expect(member.groupId).toBe(targetGroupId);

      // Source counter decremented to 0, target counter incremented to 1
      expect(await redis.get(slotBookedKey("slot-a-1"))).toBe("0");
      expect(await redis.get(slotBookedKey("slot-b-1"))).toBe("1");

      const srcGroup = await prisma.group.findUniqueOrThrow({
        where: { id: sourceGroupId },
      });
      const tgtGroup = await prisma.group.findUniqueOrThrow({
        where: { id: targetGroupId },
      });
      expect(srcGroup.status).toBe("FORMING");
      expect(tgtGroup.status).toBe("ASSIGNED");

      await new Promise((r) => setTimeout(r, 100));
      expect(orderEvents.some((e) => e.status === "REDIRECTED")).toBe(true);
      expect(groupEvents.some((e) => e.groupId === sourceGroupId)).toBe(true);
      expect(riskEvents.some((e) => e.action === "MOVE_TO_NEAREST_HUB")).toBe(
        true,
      );

      // Old token fails with 409 ORDER_NOT_READY and stays unburned
      const oldScan = await request(baseUrl)
        .post("/hub/scan")
        .set("Cookie", hubCookie)
        .send({ token: oldToken })
        .expect(409);
      expect(oldScan.body.code).toBe("ORDER_NOT_READY");

      const tokBefore = await prisma.pickupToken.findUniqueOrThrow({
        where: { orderId },
      });
      expect(tokBefore.usedAt).toBeNull();

      // Re-arrive & re-ready at target hub, then scan new token
      await request(baseUrl)
        .post(`/rider/groups/${targetGroupId}/arrive`)
        .set("Cookie", riderCookie)
        .expect(200);
      await request(baseUrl)
        .post(`/hub/orders/${orderId}/ready`)
        .set("Cookie", hubCookie)
        .expect(200);
      const newQr = await request(baseUrl)
        .get(`/orders/${orderId}/qr`)
        .set("Cookie", stuCookie)
        .expect(200);
      const newScan = await request(baseUrl)
        .post("/hub/scan")
        .set("Cookie", hubCookie)
        .send({ token: newQr.body.token })
        .expect(200);
      expect(newScan.body.status).toBe("PICKED_UP");
    } finally {
      socket.disconnect();
    }
  });

  it("T-RK-07 redirectOrder from FAILED_PICKUP works at domain level (late rescue)", async () => {
    const { orderId } = await createReadyOrder("stu-late");
    await prisma.order.update({
      where: { id: orderId },
      data: { status: "FAILED_PICKUP" },
    });

    const targets = pickRedirectTargets({
      currentHub: { id: "hub-a", lat: 12.9716, lng: 77.5946 },
      candidates: [
        {
          hubId: "hub-b",
          hubName: "Hub B",
          lat: 12.972,
          lng: 77.595,
          slotId: "slot-b-1",
          startsAt: new Date("2026-12-06T12:15:00.000Z"),
          endsAt: new Date("2026-12-06T13:00:00.000Z"),
          capacity: 5,
        },
      ],
      now: currentNow,
      lookaheadMinutes: 45,
    });

    const res = await redirectOrder(
      { prisma, redis, config, clock, logger, eventBus },
      {
        orderId,
        candidates: targets,
        score: 0.85,
        factors: { latenessNorm: 1, noShowRate: 1, congestionNorm: 0.1 },
        message: "Late rescue redirect",
      },
    );
    expect(res.outcome).toBe("REDIRECTED");
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    expect(row.status).toBe("REDIRECTED");
    expect(row.hubId).toBe("hub-b");
  });

  it("T-RK-08 >= T_REDIRECT with no capacity anywhere -> EXTEND_HOLD or NO_ACTION at cap, RiskEvent written, counters untouched", async () => {
    await seedFailedHistory("stu-nocap", 3);
    const { orderId } = await createReadyOrder("stu-nocap");
    // Fill slot-b-1 capacity (5) in Redis
    await redis.set(slotBookedKey("slot-b-1"), "5");

    currentNow = new Date("2026-12-06T12:25:00.000Z");
    await runRiskTick({
      prisma,
      redis,
      config,
      clock,
      logger,
      eventBus,
      params: TEST_PARAMS,
    });

    const ord1 = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    expect(ord1.status).toBe("READY");
    expect(ord1.holdUntil.toISOString()).toBe("2026-12-06T12:55:00.000Z");
    expect(await redis.get(slotBookedKey("slot-a-1"))).toBe("1");
    expect(await redis.get(slotBookedKey("slot-b-1"))).toBe("5");

    const ev1 = await prisma.riskEvent.findFirstOrThrow({ where: { orderId } });
    expect(ev1.action).toBe("EXTEND_HOLD");

    // Set holdUntil to cap (13:00) and advance past cooldown -> NO_ACTION written
    await prisma.order.update({
      where: { id: orderId },
      data: { holdUntil: new Date("2026-12-06T13:00:00.000Z") },
    });
    currentNow = new Date("2026-12-06T12:39:00.000Z");
    await runRiskTick({
      prisma,
      redis,
      config,
      clock,
      logger,
      eventBus,
      params: TEST_PARAMS,
    });
    const events = await prisma.riskEvent.findMany({
      where: { orderId },
      orderBy: { at: "asc" },
    });
    expect(events.map((e) => e.action)).toEqual(["EXTEND_HOLD", "NO_ACTION"]);
  });

  it("T-RK-09 20 parallel redirects into capacity 3 -> exactly 3 REDIRECTED and consistent counters", async () => {
    await prisma.slot.update({
      where: { id: "slot-b-1" },
      data: { capacity: 3 },
    });

    const orderIds: string[] = [];
    for (let i = 0; i < 20; i++) {
      const o = await createReadyOrder(`stu-par-${i}`);
      orderIds.push(o.orderId);
    }

    const targets = pickRedirectTargets({
      currentHub: { id: "hub-a", lat: 12.9716, lng: 77.5946 },
      candidates: [
        {
          hubId: "hub-b",
          hubName: "Hub B",
          lat: 12.972,
          lng: 77.595,
          slotId: "slot-b-1",
          startsAt: new Date("2026-12-06T12:15:00.000Z"),
          endsAt: new Date("2026-12-06T13:00:00.000Z"),
          capacity: 3,
        },
      ],
      now: currentNow,
      lookaheadMinutes: 45,
    });

    const results = await Promise.all(
      orderIds.map((orderId) =>
        redirectOrder(
          { prisma, redis, config, clock, logger, eventBus },
          {
            orderId,
            candidates: targets,
            score: 0.85,
            factors: { latenessNorm: 1, noShowRate: 1, congestionNorm: 0.8 },
            message: "Redirected due to high risk",
          },
        ),
      ),
    );

    const redirected = results.filter((r) => r.outcome === "REDIRECTED");
    const noCap = results.filter((r) => r.outcome === "NO_CAPACITY");
    expect(redirected).toHaveLength(3);
    expect(noCap).toHaveLength(17);

    expect(await redis.get(slotBookedKey("slot-b-1"))).toBe("3");
    const dbCountB = await prisma.order.count({
      where: { slotId: "slot-b-1", status: { not: "CANCELLED" } },
    });
    expect(dbCountB).toBe(3);
  });

  it("T-RK-10 scan racing redirect of same order -> exactly one wins with clean compensation", async () => {
    const { orderId, token, hubCookie } = await createReadyOrder("stu-race");

    const targets = pickRedirectTargets({
      currentHub: { id: "hub-a", lat: 12.9716, lng: 77.5946 },
      candidates: [
        {
          hubId: "hub-b",
          hubName: "Hub B",
          lat: 12.972,
          lng: 77.595,
          slotId: "slot-b-1",
          startsAt: new Date("2026-12-06T12:15:00.000Z"),
          endsAt: new Date("2026-12-06T13:00:00.000Z"),
          capacity: 5,
        },
      ],
      now: currentNow,
      lookaheadMinutes: 45,
    });

    const [scanRes, redRes] = await Promise.all([
      request(baseUrl)
        .post("/hub/scan")
        .set("Cookie", hubCookie)
        .send({ token }),
      redirectOrder(
        { prisma, redis, config, clock, logger, eventBus },
        {
          orderId,
          candidates: targets,
          score: 0.85,
          factors: { latenessNorm: 1, noShowRate: 1, congestionNorm: 0.1 },
          message: "Redirect race",
        },
      ),
    ]);

    const orderRow = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });

    if (scanRes.status === 200) {
      expect(redRes.outcome).toBe("SKIPPED_STATE_CHANGED");
      expect(orderRow.status).toBe("PICKED_UP");
      expect(await redis.get(slotBookedKey("slot-b-1"))).toBe("0");
      expect(await prisma.redirect.count({ where: { orderId } })).toBe(0);
    } else {
      expect(scanRes.status).toBe(409);
      expect(scanRes.body.code).toBe("ORDER_NOT_READY");
      expect(redRes.outcome).toBe("REDIRECTED");
      expect(orderRow.status).toBe("REDIRECTED");
      expect(await redis.get(slotBookedKey("slot-b-1"))).toBe("1");
      const tok = await prisma.pickupToken.findUniqueOrThrow({
        where: { orderId },
      });
      expect(tok.usedAt).toBeNull();
    }
  });
});
