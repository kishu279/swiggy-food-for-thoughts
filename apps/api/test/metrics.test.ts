import { execSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import {
  METRIC_TYPES,
  MetricsSummarySchema,
  type MetricEventType,
} from "@campus-drop/shared";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseConfig, type AppConfig } from "../src/config.js";
import { recordMetric } from "../src/domain/metrics.js";
import { createAppWithRealtime } from "../src/index.js";
import { createLogger } from "../src/logger.js";
import { createRedisClient } from "../src/redis/client.js";
import { redirectOrder } from "../src/risk/redirect.js";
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
    DEMO_CONTROLS: "false",
  });
}

function cookiePair(setCookieHeader: string[] | string | undefined): string {
  const first = Array.isArray(setCookieHeader)
    ? setCookieHeader[0]
    : setCookieHeader;
  if (!first) {
    throw new Error("Expected set-cookie header");
  }
  return first.split(";")[0] ?? first;
}

describe("Metrics Engine, Emissions & Summary", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  let currentNow = new Date("2026-12-06T12:00:00.000Z");
  const clock = { now: () => new Date(currentNow.getTime()) };
  const config = makeTestConfig();
  const logger = createLogger("silent");

  let baseUrl = "";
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
  });

  async function seedCampusAndHubs(): Promise<{
    slotAlphaId: string;
    slotBetaId: string;
    slotBetaLateId: string;
  }> {
    await prisma.slot.deleteMany();
    await prisma.hub.deleteMany();
    await prisma.campus.upsert({
      where: { id: "campus-1" },
      update: { name: "Main Campus" },
      create: { id: "campus-1", name: "Main Campus" },
    });
    await prisma.hub.createMany({
      data: [
        {
          id: "hub-alpha",
          campusId: "campus-1",
          name: "Alpha Hub",
          lat: 12.9716,
          lng: 77.5946,
          capacityPerSlot: 20,
        },
        {
          id: "hub-beta",
          campusId: "campus-1",
          name: "Beta Hub",
          lat: 12.9725,
          lng: 77.5955,
          capacityPerSlot: 20,
        },
      ],
    });
    await prisma.slot.createMany({
      data: [
        {
          id: "slot-alpha-1",
          hubId: "hub-alpha",
          startsAt: new Date("2026-12-06T12:00:00.000Z"),
          endsAt: new Date("2026-12-06T12:30:00.000Z"),
          capacity: 20,
        },
        {
          id: "slot-beta-1",
          hubId: "hub-beta",
          startsAt: new Date("2026-12-06T12:00:00.000Z"),
          endsAt: new Date("2026-12-06T12:30:00.000Z"),
          capacity: 20,
        },
        {
          id: "slot-beta-2",
          hubId: "hub-beta",
          startsAt: new Date("2026-12-06T14:00:00.000Z"),
          endsAt: new Date("2026-12-06T14:30:00.000Z"),
          capacity: 20,
        },
      ],
    });
    return {
      slotAlphaId: "slot-alpha-1",
      slotBetaId: "slot-beta-1",
      slotBetaLateId: "slot-beta-2",
    };
  }

  async function loginCookie(
    role: "student" | "hub" | "rider",
    id?: string,
  ): Promise<string> {
    const body =
      role === "student"
        ? { role, studentId: id ?? "student-mt-1" }
        : role === "rider"
          ? { role, riderId: id ?? "rider-mt-1" }
          : { role };
    const res = await request(baseUrl).post("/auth/demo").send(body);
    expect(res.status).toBe(204);
    return cookiePair(res.headers["set-cookie"]);
  }

  async function createHubOrder(
    studentCookie: string,
    hubId: string,
    slotId: string,
  ): Promise<{ id: string; groupId: string | null }> {
    const res = await request(baseUrl)
      .post("/orders")
      .set("Cookie", studentCookie)
      .send({ hubId, slotId, pickupMode: "HUB" });
    expect(res.status).toBe(201);
    return {
      id: (res.body as { id: string }).id,
      groupId: (res.body as { groupId: string | null }).groupId,
    };
  }

  it("T-MT-01 & T-MT-02 & T-MT-03 scripted N-order lifecycle yields exact pickup_success, failed_pickup, redirect_saved, and door_equivalent_stop counts", async () => {
    const { slotAlphaId } = await seedCampusAndHubs();
    const s1 = await loginCookie("student", "student-1");
    const s2 = await loginCookie("student", "student-2");
    const s3 = await loginCookie("student", "student-3");
    const s4 = await loginCookie("student", "student-4");
    const s5 = await loginCookie("student", "student-5");
    const rider = await loginCookie("rider", "rider-mt-1");
    const hub = await loginCookie("hub");

    // 5 orders booked in Alpha Hub:
    // o1: PICKED_UP normally
    // o2: REDIRECTED to Beta, arrived, READY, PICKED_UP (counts as redirect_saved + pickup_success + door_equivalent_stop)
    // o3: FAILED_PICKUP (no redirect)
    // o4: PICKED_UP normally
    // o5: CANCELLED before dispatch
    const o1 = await createHubOrder(s1, "hub-alpha", slotAlphaId);
    const o2 = await createHubOrder(s2, "hub-alpha", slotAlphaId);
    const o3 = await createHubOrder(s3, "hub-alpha", slotAlphaId);
    const o4 = await createHubOrder(s4, "hub-alpha", slotAlphaId);
    const o5 = await createHubOrder(s5, "hub-alpha", slotAlphaId);

    const cancelRes = await request(baseUrl)
      .post(`/orders/${o5.id}/cancel`)
      .set("Cookie", s5)
      .send();
    expect(cancelRes.status).toBe(200);

    const assignRes = await request(baseUrl)
      .post(`/dispatch/slots/${slotAlphaId}/assign`)
      .set("Cookie", hub)
      .send({ riderId: "rider-mt-1" });
    expect(assignRes.status).toBe(200);

    currentNow = new Date("2026-12-06T12:10:00.000Z");
    const arriveAlpha = await request(baseUrl)
      .post(`/rider/groups/${o1.groupId}/arrive`)
      .set("Cookie", rider)
      .send();
    expect(arriveAlpha.status).toBe(200);

    currentNow = new Date("2026-12-06T12:10:45.000Z");
    for (const id of [o1.id, o2.id, o3.id, o4.id]) {
      const readyRes = await request(baseUrl)
        .post(`/hub/orders/${id}/ready`)
        .set("Cookie", hub)
        .send();
      expect(readyRes.status).toBe(200);
    }

    // Pick up o1 & o4 normally
    for (const [id, sc] of [
      [o1.id, s1],
      [o4.id, s4],
    ] as const) {
      const qr = await request(baseUrl)
        .get(`/orders/${id}/qr`)
        .set("Cookie", sc);
      expect(qr.status).toBe(200);
      const scan = await request(baseUrl)
        .post("/hub/scan")
        .set("Cookie", hub)
        .send({ token: (qr.body as { token: string }).token });
      expect(scan.status).toBe(200);
    }

    // Redirect o2 from Alpha -> Beta while READY, then deliver and pick up at Beta
    currentNow = new Date("2026-12-06T12:20:00.000Z");
    const redRes = await redirectOrder(
      { prisma, redis, config, clock, logger },
      {
        orderId: o2.id,
        candidates: [
          {
            hubId: "hub-beta",
            hubName: "Beta Hub",
            slotId: "slot-beta-1",
            slotStartsAt: new Date("2026-12-06T12:00:00.000Z"),
            slotEndsAt: new Date("2026-12-06T12:30:00.000Z"),
            capacity: 20,
            distanceKm: 0.14,
          },
        ],
        score: 0.85,
        factors: { latenessNorm: 0.9, noShowRate: 0, congestionNorm: 0.2 },
        message: "Order moved to Beta Hub",
      },
    );
    expect(redRes.outcome).toBe("REDIRECTED");

    const o2AfterRed = await prisma.order.findUniqueOrThrow({
      where: { id: o2.id },
      select: { groupId: true, status: true },
    });
    expect(o2AfterRed.status).toBe("REDIRECTED");

    currentNow = new Date("2026-12-06T12:22:00.000Z");
    const arriveBeta = await request(baseUrl)
      .post(`/rider/groups/${o2AfterRed.groupId}/arrive`)
      .set("Cookie", rider)
      .send();
    expect(arriveBeta.status).toBe(200);

    currentNow = new Date("2026-12-06T12:22:30.000Z");
    const readyBeta = await request(baseUrl)
      .post(`/hub/orders/${o2.id}/ready`)
      .set("Cookie", hub)
      .send();
    expect(readyBeta.status).toBe(200);

    const o2Qr = await request(baseUrl)
      .get(`/orders/${o2.id}/qr`)
      .set("Cookie", s2);
    expect(o2Qr.status).toBe(200);
    const o2Scan = await request(baseUrl)
      .post("/hub/scan")
      .set("Cookie", hub)
      .send({ token: (o2Qr.body as { token: string }).token });
    expect(o2Scan.status).toBe(200);

    // Advance past holdUntil (12:45) so o3 hits FAILED_PICKUP via risk tick
    currentNow = new Date("2026-12-06T12:46:00.000Z");
    const tickRes = await runRiskTick({
      prisma,
      redis,
      config,
      clock,
      logger,
    });
    expect(tickRes.failedCount).toBe(1);

    const dbPickedUp = await prisma.order.count({
      where: { status: "PICKED_UP" },
    });
    const dbFailed = await prisma.order.findMany({
      where: { status: "FAILED_PICKUP" },
      select: { id: true },
    });
    expect(dbPickedUp).toBe(3); // o1, o4, o2
    expect(dbFailed).toHaveLength(1); // o3

    const pickupCount = await prisma.metricEvent.count({
      where: { type: "pickup_success" },
    });
    const failedCount = await prisma.metricEvent.count({
      where: { type: "failed_pickup" },
    });
    const doorStopCount = await prisma.metricEvent.count({
      where: { type: "door_equivalent_stop" },
    });
    const redirectSavedCount = await prisma.metricEvent.count({
      where: { type: "redirect_saved" },
    });

    // T-MT-01
    expect(pickupCount).toBe(dbPickedUp);
    // T-MT-02
    expect(failedCount).toBe(dbFailed.length);
    const o3FailedEvent = await prisma.metricEvent.findUnique({
      where: { dedupeKey: `failed_pickup:${o3.id}` },
    });
    expect(o3FailedEvent?.type).toBe("failed_pickup");
    // T-MT-03 (completed hub orders only)
    expect(doorStopCount).toBe(dbPickedUp);
    // redirect_saved only on o2 (which has a Redirect row and hit PICKED_UP)
    expect(redirectSavedCount).toBe(1);
  });

  it("T-MT-04 exactly-once metrics under concurrent scans, scan-vs-redirect race, and duplicate recordMetric calls", async () => {
    const { slotAlphaId } = await seedCampusAndHubs();
    const s1 = await loginCookie("student", "s-race-1");
    const s2 = await loginCookie("student", "s-race-2");
    const rider = await loginCookie("rider", "rider-race");
    const hub = await loginCookie("hub");

    // 1. Duplicate recordMetric with same dedupeKey produces 1 row
    const o1 = await createHubOrder(s1, "hub-alpha", slotAlphaId);
    await recordMetric(prisma, {
      type: "slot_booked",
      orderId: o1.id,
      dedupeKey: `slot_booked:${o1.id}`,
      at: currentNow,
    });
    expect(
      await prisma.metricEvent.count({
        where: { dedupeKey: `slot_booked:${o1.id}` },
      }),
    ).toBe(1);

    // Prepare o1 and o2 to READY
    const o2 = await createHubOrder(s2, "hub-alpha", slotAlphaId);
    await request(baseUrl)
      .post(`/dispatch/slots/${slotAlphaId}/assign`)
      .set("Cookie", hub)
      .send({ riderId: "rider-race" });
    await request(baseUrl)
      .post(`/rider/groups/${o1.groupId}/arrive`)
      .set("Cookie", rider)
      .send();
    await request(baseUrl)
      .post(`/hub/orders/${o1.id}/ready`)
      .set("Cookie", hub)
      .send();
    await request(baseUrl)
      .post(`/hub/orders/${o2.id}/ready`)
      .set("Cookie", hub)
      .send();

    const qr1 = await request(baseUrl)
      .get(`/orders/${o1.id}/qr`)
      .set("Cookie", s1);
    const token1 = (qr1.body as { token: string }).token;

    // 2. Simultaneous scans of o1 -> 1x 200, 1x 409 TOKEN_USED, exactly 1 pickup_success + 1 door_equivalent_stop
    const [scanA, scanB] = await Promise.all([
      request(baseUrl)
        .post("/hub/scan")
        .set("Cookie", hub)
        .send({ token: token1 }),
      request(baseUrl)
        .post("/hub/scan")
        .set("Cookie", hub)
        .send({ token: token1 }),
    ]);
    expect([scanA.status, scanB.status].sort()).toEqual([200, 409]);
    expect(
      await prisma.metricEvent.count({
        where: { orderId: o1.id, type: "pickup_success" },
      }),
    ).toBe(1);
    expect(
      await prisma.metricEvent.count({
        where: { orderId: o1.id, type: "door_equivalent_stop" },
      }),
    ).toBe(1);

    // 3. Scan racing redirect on o2 -> consistent terminal outcome vs metrics
    const qr2 = await request(baseUrl)
      .get(`/orders/${o2.id}/qr`)
      .set("Cookie", s2);
    const token2 = (qr2.body as { token: string }).token;

    const [raceScan, raceRedirect] = await Promise.all([
      request(baseUrl)
        .post("/hub/scan")
        .set("Cookie", hub)
        .send({ token: token2 }),
      redirectOrder(
        { prisma, redis, config, clock, logger },
        {
          orderId: o2.id,
          candidates: [
            {
              hubId: "hub-beta",
              hubName: "Beta Hub",
              slotId: "slot-beta-1",
              slotStartsAt: new Date("2026-12-06T12:00:00.000Z"),
              slotEndsAt: new Date("2026-12-06T12:30:00.000Z"),
              capacity: 20,
              distanceKm: 0.14,
            },
          ],
          score: 0.85,
          factors: { latenessNorm: 0.9, noShowRate: 0, congestionNorm: 0.2 },
          message: "Order moved to Beta Hub",
        },
      ),
    ]);

    const o2Final = await prisma.order.findUniqueOrThrow({
      where: { id: o2.id },
      select: { status: true },
    });
    const o2PickupMetrics = await prisma.metricEvent.count({
      where: { orderId: o2.id, type: "pickup_success" },
    });
    const o2DoorMetrics = await prisma.metricEvent.count({
      where: { orderId: o2.id, type: "door_equivalent_stop" },
    });

    if (o2Final.status === "PICKED_UP") {
      expect(raceScan.status).toBe(200);
      expect(raceRedirect.outcome).toBe("SKIPPED_STATE_CHANGED");
      expect(o2PickupMetrics).toBe(1);
      expect(o2DoorMetrics).toBe(1);
    } else {
      expect(o2Final.status).toBe("REDIRECTED");
      expect(raceScan.status).toBe(409);
      expect(raceRedirect.outcome).toBe("REDIRECTED");
      expect(o2PickupMetrics).toBe(0);
      expect(o2DoorMetrics).toBe(0);
    }
  });

  it("T-MT-05 summary correctness on empty DB, hand-computed scenario, from/to filtering, and 400 invalid range", async () => {
    const anyStudent = await loginCookie("student", "student-sum-1");

    // 1. Unauthenticated -> 401
    const unauth = await request(baseUrl).get("/metrics/summary");
    expect(unauth.status).toBe(401);

    // 2. Empty DB -> zeros & nulls, no NaN
    const emptyRes = await request(baseUrl)
      .get("/metrics/summary")
      .set("Cookie", anyStudent);
    expect(emptyRes.status).toBe(200);
    const emptyParsed = MetricsSummarySchema.parse(emptyRes.body);
    expect(emptyParsed).toEqual({
      counts: Object.fromEntries(METRIC_TYPES.map((t) => [t, 0])),
      pickupSuccessRate: null,
      redirectSaved: 0,
      avgRiderWaitSeconds: null,
      doorEquivalentStops: 0,
      feedback: {
        count: 0,
        average: null,
        byTag: {
          ON_TIME: 0,
          LATE: 0,
          WRONG_ITEMS: 0,
          HUB_CROWDED: 0,
          QR_PROBLEM: 0,
          OTHER: 0,
        },
        byRating: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 },
      },
    });

    // 3. Invalid date range / invalid timestamp -> 400 VALIDATION_ERROR
    const invalidRange = await request(baseUrl)
      .get("/metrics/summary")
      .set("Cookie", anyStudent)
      .query({
        from: "2026-12-06T15:00:00.000Z",
        to: "2026-12-06T12:00:00.000Z",
      });
    expect(invalidRange.status).toBe(400);
    expect((invalidRange.body as { code: string }).code).toBe(
      "VALIDATION_ERROR",
    );

    const invalidDate = await request(baseUrl)
      .get("/metrics/summary")
      .set("Cookie", anyStudent)
      .query({ from: "not-a-date" });
    expect(invalidDate.status).toBe(400);

    // 4. Populate known counts & feedback across two distinct windows
    const { slotAlphaId, slotBetaLateId } = await seedCampusAndHubs();
    const s1 = await loginCookie("student", "student-a");
    const s2 = await loginCookie("student", "student-b");
    const s3 = await loginCookie("student", "student-c");
    const rider = await loginCookie("rider", "rider-sum");
    const hub = await loginCookie("hub");

    // Window 1: 12:00 - 12:30 -> o1 (Alpha PICKED_UP), o2 (Alpha FAILED_PICKUP)
    currentNow = new Date("2026-12-06T12:00:00.000Z");
    const o1 = await createHubOrder(s1, "hub-alpha", slotAlphaId);
    const o2 = await createHubOrder(s2, "hub-alpha", slotAlphaId);

    await request(baseUrl)
      .post(`/dispatch/slots/${slotAlphaId}/assign`)
      .set("Cookie", hub)
      .send({ riderId: "rider-sum" });

    currentNow = new Date("2026-12-06T12:05:00.000Z");
    await request(baseUrl)
      .post(`/rider/groups/${o1.groupId}/arrive`)
      .set("Cookie", rider)
      .send();

    currentNow = new Date("2026-12-06T12:06:00.000Z"); // +60s rider wait on group Alpha
    await request(baseUrl)
      .post(`/hub/orders/${o1.id}/ready`)
      .set("Cookie", hub)
      .send();
    await request(baseUrl)
      .post(`/hub/orders/${o2.id}/ready`)
      .set("Cookie", hub)
      .send();

    currentNow = new Date("2026-12-06T12:10:00.000Z");
    const qr1 = await request(baseUrl)
      .get(`/orders/${o1.id}/qr`)
      .set("Cookie", s1);
    await request(baseUrl)
      .post("/hub/scan")
      .set("Cookie", hub)
      .send({ token: (qr1.body as { token: string }).token });

    const fb1 = await request(baseUrl)
      .post("/feedback")
      .set("Cookie", s1)
      .send({
        orderId: o1.id,
        rating: 5,
        tag: "ON_TIME",
        note: "SECRET_NOTE_SHOULD_NOT_LEAK",
      });
    expect(fb1.status).toBe(201);

    // Window 2: 12:46 -> o2 fails pickup (at > holdUntil 12:45); 14:00 -> o3 on Beta picked up with wait 120s & rating 3 LATE
    currentNow = new Date("2026-12-06T12:46:00.000Z");
    await runRiskTick({ prisma, redis, config, clock, logger });

    currentNow = new Date("2026-12-06T14:00:00.000Z");
    const o3 = await createHubOrder(s3, "hub-beta", slotBetaLateId);
    const assignLate = await request(baseUrl)
      .post(`/dispatch/slots/${slotBetaLateId}/assign`)
      .set("Cookie", hub)
      .send({ riderId: "rider-sum" });
    expect(assignLate.status).toBe(200);
    currentNow = new Date("2026-12-06T14:02:00.000Z");
    const arriveLate = await request(baseUrl)
      .post(`/rider/groups/${o3.groupId}/arrive`)
      .set("Cookie", rider)
      .send();
    expect(arriveLate.status).toBe(200);
    currentNow = new Date("2026-12-06T14:04:00.000Z"); // +120s rider wait on group Beta
    const readyLate = await request(baseUrl)
      .post(`/hub/orders/${o3.id}/ready`)
      .set("Cookie", hub)
      .send();
    expect(readyLate.status).toBe(200);
    const qr3 = await request(baseUrl)
      .get(`/orders/${o3.id}/qr`)
      .set("Cookie", s3);
    expect(qr3.status).toBe(200);
    const scan3 = await request(baseUrl)
      .post("/hub/scan")
      .set("Cookie", hub)
      .send({ token: (qr3.body as { token: string }).token });
    expect(scan3.status).toBe(200);
    const fb2 = await request(baseUrl)
      .post("/feedback")
      .set("Cookie", s3)
      .send({ orderId: o3.id, rating: 3, tag: "LATE" });
    expect(fb2.status).toBe(201);

    // All-time summary check:
    // orders: 3 created, 3 slot_booked, 2 pickup_success, 1 failed_pickup, 2 door_equivalent_stop, 2 rider_wait (60, 120 -> avg 90)
    // pickupSuccessRate = 2 / 3
    // feedback: count 2, average (5+3)/2 = 4, byTag { ON_TIME: 1, LATE: 1 }, byRating { "3": 1, "5": 1 }
    const allRes = await request(baseUrl)
      .get("/metrics/summary")
      .set("Cookie", anyStudent);
    expect(allRes.status).toBe(200);
    const allSummary = MetricsSummarySchema.parse(allRes.body);
    expect(allSummary.counts.order_created).toBe(3);
    expect(allSummary.counts.slot_booked).toBe(3);
    expect(allSummary.counts.pickup_success).toBe(2);
    expect(allSummary.counts.failed_pickup).toBe(1);
    expect(allSummary.counts.rider_wait_seconds).toBe(2);
    expect(allSummary.doorEquivalentStops).toBe(2);
    expect(allSummary.redirectSaved).toBe(0);
    expect(allSummary.pickupSuccessRate).toBeCloseTo(2 / 3, 6);
    expect(allSummary.avgRiderWaitSeconds).toBeCloseTo(90, 6);
    expect(allSummary.feedback.count).toBe(2);
    expect(allSummary.feedback.average).toBeCloseTo(4, 6);
    expect(allSummary.feedback.byTag.ON_TIME).toBe(1);
    expect(allSummary.feedback.byTag.LATE).toBe(1);
    expect(allSummary.feedback.byRating["5"]).toBe(1);
    expect(allSummary.feedback.byRating["3"]).toBe(1);

    // Ensure no note/orderId/studentId leaks anywhere in response JSON
    const rawJson = JSON.stringify(allSummary);
    expect(rawJson).not.toContain("SECRET_NOTE_SHOULD_NOT_LEAK");
    expect(rawJson).not.toContain(o1.id);
    expect(rawJson).not.toContain("student-a");

    // Window 1 filter [12:00, 12:30] -> excludes o2's failed_pickup (12:46) and all of o3 (14:00)
    const win1Res = await request(baseUrl)
      .get("/metrics/summary")
      .set("Cookie", anyStudent)
      .query({
        from: "2026-12-06T12:00:00.000Z",
        to: "2026-12-06T12:30:00.000Z",
      });
    expect(win1Res.status).toBe(200);
    const win1 = MetricsSummarySchema.parse(win1Res.body);
    expect(win1.counts.order_created).toBe(2);
    expect(win1.counts.pickup_success).toBe(1);
    expect(win1.counts.failed_pickup).toBe(0);
    expect(win1.pickupSuccessRate).toBe(1);
    expect(win1.avgRiderWaitSeconds).toBeCloseTo(60, 6);
    expect(win1.feedback.count).toBe(1);
    expect(win1.feedback.average).toBe(5);
  });

  it("T-MT-06 every distinct MetricEvent.type in full flow is in METRIC_TYPES and only domain/metrics.ts writes MetricEvent", async () => {
    const { slotAlphaId } = await seedCampusAndHubs();
    const s1 = await loginCookie("student", "s-cat-1");
    const s2 = await loginCookie("student", "s-cat-2");
    const rider = await loginCookie("rider", "rider-cat");
    const hub = await loginCookie("hub");

    const o1 = await createHubOrder(s1, "hub-alpha", slotAlphaId);
    const o2 = await createHubOrder(s2, "hub-alpha", slotAlphaId);
    await request(baseUrl)
      .post(`/orders/${o2.id}/cancel`)
      .set("Cookie", s2)
      .send();
    await request(baseUrl)
      .post(`/dispatch/slots/${slotAlphaId}/assign`)
      .set("Cookie", hub)
      .send({ riderId: "rider-cat" });
    currentNow = new Date("2026-12-06T12:05:00.000Z");
    await request(baseUrl)
      .post(`/rider/groups/${o1.groupId}/arrive`)
      .set("Cookie", rider)
      .send();
    currentNow = new Date("2026-12-06T12:06:00.000Z");
    await request(baseUrl)
      .post(`/hub/orders/${o1.id}/ready`)
      .set("Cookie", hub)
      .send();
    const qr1 = await request(baseUrl)
      .get(`/orders/${o1.id}/qr`)
      .set("Cookie", s1);
    await request(baseUrl)
      .post("/hub/scan")
      .set("Cookie", hub)
      .send({ token: (qr1.body as { token: string }).token });

    const distinctRows = await prisma.metricEvent.findMany({
      distinct: ["type"],
      select: { type: true },
    });
    const catalogSet = new Set<string>(METRIC_TYPES);
    expect(distinctRows.length).toBeGreaterThan(0);
    for (const row of distinctRows) {
      expect(catalogSet.has(row.type as MetricEventType)).toBe(true);
    }

    // AST-free grep check: MetricEvent writers must exist ONLY in apps/api/src/domain/metrics.ts
    const repoRoot = resolve(import.meta.dirname, "../../..");
    const grepOutput = execSync(
      'grep -rn --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=generated -E "metricEvent\\.(create|createMany|upsert)|INSERT INTO \\"MetricEvent\\"" apps packages | grep -v "/test/" || true',
      { cwd: repoRoot, encoding: "utf8" },
    );
    const nonMetricsLines = grepOutput
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .filter((line) => !line.startsWith("apps/api/src/domain/metrics.ts:"));
    expect(nonMetricsLines).toEqual([]);
  });

  it("T-MT-07 rolled-back transaction leaves zero MetricEvent rows", async () => {
    const { slotAlphaId } = await seedCampusAndHubs();
    const s1 = await loginCookie("student", "s-rb-1");
    const o1 = await createHubOrder(s1, "hub-alpha", slotAlphaId);
    const beforeCount = await prisma.metricEvent.count();

    await expect(
      prisma.$transaction(async (tx) => {
        await recordMetric(tx, {
          type: "pickup_success",
          orderId: o1.id,
          dedupeKey: `pickup_success:${o1.id}`,
          at: currentNow,
        });
        throw new Error("Simulated failure triggering rollback");
      }),
    ).rejects.toThrow("Simulated failure triggering rollback");

    const afterCount = await prisma.metricEvent.count();
    expect(afterCount).toBe(beforeCount);
  });

  it("T-MT-08 rider_wait_seconds written once per group from Clock timestamps; second READY member writes nothing", async () => {
    const { slotAlphaId } = await seedCampusAndHubs();
    const s1 = await loginCookie("student", "s-rw-1");
    const s2 = await loginCookie("student", "s-rw-2");
    const rider = await loginCookie("rider", "rider-rw");
    const hub = await loginCookie("hub");

    const o1 = await createHubOrder(s1, "hub-alpha", slotAlphaId);
    const o2 = await createHubOrder(s2, "hub-alpha", slotAlphaId);
    expect(o1.groupId).toBe(o2.groupId);

    await request(baseUrl)
      .post(`/dispatch/slots/${slotAlphaId}/assign`)
      .set("Cookie", hub)
      .send({ riderId: "rider-rw" });

    currentNow = new Date("2026-12-06T12:10:00.000Z");
    await request(baseUrl)
      .post(`/rider/groups/${o1.groupId}/arrive`)
      .set("Cookie", rider)
      .send();

    // First member hits READY after 42.5s
    currentNow = new Date("2026-12-06T12:10:42.500Z");
    const r1 = await request(baseUrl)
      .post(`/hub/orders/${o1.id}/ready`)
      .set("Cookie", hub)
      .send();
    expect(r1.status).toBe(200);

    // Second member hits READY later (90s after arrival) -> must NOT write a second event or overwrite valueNum
    currentNow = new Date("2026-12-06T12:11:30.000Z");
    const r2 = await request(baseUrl)
      .post(`/hub/orders/${o2.id}/ready`)
      .set("Cookie", hub)
      .send();
    expect(r2.status).toBe(200);

    const waitEvents = await prisma.metricEvent.findMany({
      where: { type: "rider_wait_seconds" },
    });
    expect(waitEvents).toHaveLength(1);
    expect(waitEvents[0]?.dedupeKey).toBe(`rider_wait:${o1.groupId}`);
    expect(waitEvents[0]?.valueNum).toBeCloseTo(42.5, 6);
  });
});
