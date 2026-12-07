import type { AddressInfo } from "node:net";
import {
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
import { createRedisClient } from "../src/redis/client.js";
import type { RiskParams } from "../src/risk/params.js";
import { scoreRisk } from "../src/risk/score.js";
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
  REDIRECT_LOOKAHEAD_MINUTES: 30,
  RISK_COOLDOWN_MINUTES: 10,
};

function cookiePair(setCookieHeader: string[] | string | undefined): string {
  const first = Array.isArray(setCookieHeader)
    ? setCookieHeader[0]
    : setCookieHeader;
  if (!first) throw new Error("Expected set-cookie header");
  return first.split(";")[0] ?? first;
}

describe("Risk Scorer & Tick Engine", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  let currentNow = new Date("2026-12-06T12:15:00.000Z");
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

    await prisma.hub.create({
      data: {
        id: "hub-a",
        name: "Hub A",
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
        id: "slot-a-1",
        hubId: "hub-a",
        startsAt: new Date("2026-12-06T12:00:00.000Z"),
        endsAt: new Date("2026-12-06T12:30:00.000Z"),
        capacity: 10,
      },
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
    stuCookie: string;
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

    return { orderId, groupId, stuCookie, hubCookie };
  }

  it("U-RK-01 scoreRisk is monotonic, clamps to [0,1], and ignores history below MIN_HISTORY", () => {
    const base = {
      now: new Date("2026-12-06T12:10:00.000Z"),
      readyAt: new Date("2026-12-06T12:00:00.000Z"),
      slotStartsAt: new Date("2026-12-06T12:00:00.000Z"),
      priorOrders: 2,
      priorFailedPickups: 2,
      slotBooked: 2,
      slotCapacity: 10,
    };
    const rLowHist = scoreRisk(base, TEST_PARAMS);
    expect(rLowHist.factors.noShowRate).toBe(0);

    const rWithHist = scoreRisk({ ...base, priorOrders: 3 }, TEST_PARAMS);
    expect(rWithHist.risk).toBeGreaterThan(rLowHist.risk);

    const rLater = scoreRisk(
      { ...base, now: new Date("2026-12-06T12:25:00.000Z") },
      TEST_PARAMS,
    );
    expect(rLater.risk).toBeGreaterThan(rLowHist.risk);

    const rCongested = scoreRisk({ ...base, slotBooked: 9 }, TEST_PARAMS);
    expect(rCongested.risk).toBeGreaterThan(rLowHist.risk);

    const rClamped = scoreRisk(
      {
        ...base,
        now: new Date("2026-12-06T14:00:00.000Z"),
        priorOrders: 5,
        priorFailedPickups: 5,
        slotBooked: 20,
      },
      TEST_PARAMS,
    );
    expect(rClamped.risk).toBe(1);
  });

  it("T-RK-05 history of failed pickups raises score vs identical case without history", () => {
    const common = {
      now: new Date("2026-12-06T12:10:00.000Z"),
      readyAt: new Date("2026-12-06T12:00:00.000Z"),
      slotStartsAt: new Date("2026-12-06T12:00:00.000Z"),
      slotBooked: 4,
      slotCapacity: 10,
    };
    const noHistory = scoreRisk(
      { ...common, priorOrders: 4, priorFailedPickups: 0 },
      TEST_PARAMS,
    );
    const withFailures = scoreRisk(
      { ...common, priorOrders: 4, priorFailedPickups: 2 },
      TEST_PARAMS,
    );
    expect(withFailures.risk).toBeGreaterThan(noHistory.risk);
  });

  it("T-RK-01 below T_WARN -> NO_ACTION and no RiskEvent written", async () => {
    const { orderId } = await createReadyOrder("stu-low");
    // 1 minute late, 1/10 booked -> risk ~ 0.038 < 0.35
    currentNow = new Date("2026-12-06T12:01:00.000Z");

    const res = await runRiskTick({
      prisma,
      redis,
      config,
      clock,
      logger,
      eventBus,
      params: TEST_PARAMS,
    });
    expect(res.warnedCount).toBe(0);
    expect(res.redirectedCount).toBe(0);

    const events = await prisma.riskEvent.findMany({ where: { orderId } });
    expect(events).toHaveLength(0);
  });

  it("T-RK-02 warn band -> EXTEND_HOLD pushes holdUntil capped at MAX_HOLD_MINUTES, cooldown skips repeat", async () => {
    const { orderId } = await createReadyOrder("stu-warn");
    // 25 min late -> 0.55*(25/30) + 0.20*(1/10) = 0.478 in [0.35, 0.65)
    currentNow = new Date("2026-12-06T12:25:00.000Z");

    const tick1 = await runRiskTick({
      prisma,
      redis,
      config,
      clock,
      logger,
      eventBus,
      params: TEST_PARAMS,
    });
    expect(tick1.warnedCount).toBe(1);

    const after1 = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    // Initial holdUntil was 12:45; +10m = 12:55 (cap is 12:30 + 30m = 13:00)
    expect(after1.holdUntil.toISOString()).toBe("2026-12-06T12:55:00.000Z");

    // Second tick inside 10m cooldown -> writes nothing
    currentNow = new Date("2026-12-06T12:28:00.000Z");
    const tick2 = await runRiskTick({
      prisma,
      redis,
      config,
      clock,
      logger,
      eventBus,
      params: TEST_PARAMS,
    });
    expect(tick2.warnedCount).toBe(0);

    const eventsAfterCooldown = await prisma.riskEvent.findMany({
      where: { orderId },
    });
    expect(eventsAfterCooldown).toHaveLength(1);

    // Advance past 10m cooldown -> extends again, capped at 13:00 (MAX_HOLD_MINUTES=30)
    currentNow = new Date("2026-12-06T12:39:00.000Z");
    const tick3 = await runRiskTick({
      prisma,
      redis,
      config,
      clock,
      logger,
      eventBus,
      params: TEST_PARAMS,
    });
    expect(tick3.warnedCount).toBe(1);
    const after3 = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    expect(after3.holdUntil.toISOString()).toBe("2026-12-06T13:00:00.000Z");
  });

  it("T-RK-04 warn band + qualifying groupmate -> NOTIFY_GROUP_MEMBER without leaking identity; past holdUntil -> FAILED_PICKUP", async () => {
    const mate = await createReadyOrder("stu-mate-secret");
    const atRisk = await createReadyOrder("stu-at-risk-secret");

    // Mate opts in and picks up
    await request(baseUrl)
      .post(`/groups/${mate.groupId}/join`)
      .set("Cookie", mate.stuCookie)
      .send({ orderId: mate.orderId })
      .expect(200);

    const qrRes = await request(baseUrl)
      .get(`/orders/${mate.orderId}/qr`)
      .set("Cookie", mate.stuCookie)
      .expect(200);

    await request(baseUrl)
      .post("/hub/scan")
      .set("Cookie", mate.hubCookie)
      .send({ token: qrRes.body.token })
      .expect(200);

    // Mate listens on their order room
    const mateSocket: Socket = await new Promise((resolveSocket, reject) => {
      const s = createClient(baseUrl, {
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
        extraHeaders: { cookie: mate.stuCookie },
      });
      s.once("connect", () => resolveSocket(s));
      s.once("connect_error", reject);
    });

    try {
      await new Promise<void>((resolveJoin, rejectJoin) => {
        mateSocket.emit(
          SOCKET_EVENTS.ROOM_JOIN,
          { room: `order:${mate.orderId}` },
          (ack: { ok: boolean }) => {
            if (ack.ok) resolveJoin();
            else rejectJoin(new Error("room.join failed"));
          },
        );
      });

      const waitNotify = new Promise<RiskRedirectPayload>(
        (resolveEv, reject) => {
          const timer = setTimeout(
            () =>
              reject(new Error("Timed out waiting for NOTIFY_GROUP_MEMBER")),
            3000,
          );
          mateSocket.on(SOCKET_EVENTS.RISK_REDIRECT, (raw: unknown) => {
            const parsed = RiskRedirectPayloadSchema.safeParse(raw);
            if (
              parsed.success &&
              parsed.data.action === "NOTIFY_GROUP_MEMBER"
            ) {
              clearTimeout(timer);
              resolveEv(parsed.data);
            }
          });
        },
      );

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

      const payload = await waitNotify;
      expect(payload.orderId).toBe(mate.orderId);
      expect(payload.message).not.toContain("stu-at-risk-secret");
      expect(payload.message).not.toContain(atRisk.orderId);

      // Now advance past holdUntil (12:45) -> FAILED_PICKUP with metric
      currentNow = new Date("2026-12-06T12:46:00.000Z");
      const failTick = await runRiskTick({
        prisma,
        redis,
        config,
        clock,
        logger,
        eventBus,
        params: TEST_PARAMS,
      });
      expect(failTick.failedCount).toBe(1);

      const failedOrder = await prisma.order.findUniqueOrThrow({
        where: { id: atRisk.orderId },
      });
      expect(failedOrder.status).toBe("FAILED_PICKUP");

      const failedMetric = await prisma.metricEvent.findFirst({
        where: { orderId: atRisk.orderId, type: "failed_pickup" },
      });
      expect(failedMetric).not.toBeNull();
    } finally {
      mateSocket.disconnect();
    }
  });

  it("T-RK-11 concurrent ticks: second skips on lock", async () => {
    await createReadyOrder("stu-lock");
    currentNow = new Date("2026-12-06T12:25:00.000Z");

    const [t1, t2] = await Promise.all([
      runRiskTick({
        prisma,
        redis,
        config,
        clock,
        logger,
        eventBus,
        params: TEST_PARAMS,
      }),
      runRiskTick({
        prisma,
        redis,
        config,
        clock,
        logger,
        eventBus,
        params: TEST_PARAMS,
      }),
    ]);

    const skippedCount = [t1.skipped, t2.skipped].filter(Boolean).length;
    expect(skippedCount).toBe(1);
  });
});
