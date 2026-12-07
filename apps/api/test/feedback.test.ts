import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { FeedbackDtoSchema } from "@campus-drop/shared";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import pino from "pino";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseConfig, type AppConfig } from "../src/config.js";
import { createAppWithRealtime } from "../src/index.js";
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
    LOG_LEVEL: "info",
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

function cookiePair(setCookieHeader: string[] | string | undefined): string {
  const first = Array.isArray(setCookieHeader)
    ? setCookieHeader[0]
    : setCookieHeader;
  if (!first) {
    throw new Error("Expected set-cookie header");
  }
  return first.split(";")[0] ?? first;
}

describe("Feedback Endpoint & Note Privacy", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  const currentNow = new Date("2026-12-06T12:15:00.000Z");
  const clock = { now: () => new Date(currentNow.getTime()) };
  const config = makeTestConfig();

  const logLines: string[] = [];
  const logStream = new Writable({
    write(chunk, _encoding, callback) {
      logLines.push(chunk.toString("utf8"));
      callback();
    },
  });
  const logger = pino(
    {
      level: "info",
      redact: [
        "req.headers.cookie",
        "req.headers.authorization",
        "authorization",
        "*.authorization",
        "apiKey",
        "*.apiKey",
        "AI_API_KEY",
        "*.AI_API_KEY",
        "token",
        "*.token",
        "note",
        "*.note",
      ],
    },
    logStream,
  );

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
    logLines.length = 0;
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

    await prisma.campus.upsert({
      where: { id: "campus-1" },
      update: { name: "Main Campus" },
      create: { id: "campus-1", name: "Main Campus" },
    });
    await prisma.hub.create({
      data: {
        id: "hub-fb-1",
        campusId: "campus-1",
        name: "Feedback Hub",
        lat: 12.9716,
        lng: 77.5946,
        capacityPerSlot: 20,
      },
    });
    await prisma.slot.create({
      data: {
        id: "slot-fb-1",
        hubId: "hub-fb-1",
        startsAt: new Date("2026-12-06T12:00:00.000Z"),
        endsAt: new Date("2026-12-06T12:30:00.000Z"),
        capacity: 20,
      },
    });
  });

  async function loginCookie(
    role: "student" | "hub" | "rider",
    id?: string,
  ): Promise<string> {
    const body =
      role === "student"
        ? { role, studentId: id ?? "student-fb-1" }
        : role === "rider"
          ? { role, riderId: id ?? "rider-fb-1" }
          : { role };
    const res = await request(baseUrl).post("/auth/demo").send(body);
    expect(res.status).toBe(204);
    return cookiePair(res.headers["set-cookie"]);
  }

  async function createPickedUpOrder(studentId: string): Promise<{
    orderId: string;
    studentCookie: string;
  }> {
    const studentCookie = await loginCookie("student", studentId);
    const riderCookie = await loginCookie("rider", "rider-fb-1");
    const hubCookie = await loginCookie("hub");

    const createRes = await request(baseUrl)
      .post("/orders")
      .set("Cookie", studentCookie)
      .send({ hubId: "hub-fb-1", slotId: "slot-fb-1", pickupMode: "HUB" });
    expect(createRes.status).toBe(201);
    const order = createRes.body as { id: string; groupId: string };

    await request(baseUrl)
      .post("/dispatch/slots/slot-fb-1/assign")
      .set("Cookie", hubCookie)
      .send({ riderId: "rider-fb-1" });
    await request(baseUrl)
      .post(`/rider/groups/${order.groupId}/arrive`)
      .set("Cookie", riderCookie)
      .send();
    await request(baseUrl)
      .post(`/hub/orders/${order.id}/ready`)
      .set("Cookie", hubCookie)
      .send();

    const qrRes = await request(baseUrl)
      .get(`/orders/${order.id}/qr`)
      .set("Cookie", studentCookie);
    expect(qrRes.status).toBe(200);
    const scanRes = await request(baseUrl)
      .post("/hub/scan")
      .set("Cookie", hubCookie)
      .send({ token: (qrRes.body as { token: string }).token });
    expect(scanRes.status).toBe(200);

    return { orderId: order.id, studentCookie };
  }

  it("T-FB-01 feedback validation, ownership, state guard, happy path (201), and duplicate 409 FEEDBACK_EXISTS", async () => {
    const { orderId, studentCookie } =
      await createPickedUpOrder("student-fb-1");
    const otherStudent = await loginCookie("student", "student-fb-2");
    const hubCookie = await loginCookie("hub");

    // Non-PICKED_UP order -> 409 FEEDBACK_NOT_ALLOWED
    const pendingRes = await request(baseUrl)
      .post("/orders")
      .set("Cookie", studentCookie)
      .send({ hubId: "hub-fb-1", slotId: "slot-fb-1", pickupMode: "HUB" });
    const pendingId = (pendingRes.body as { id: string }).id;
    const notPickedUp = await request(baseUrl)
      .post("/feedback")
      .set("Cookie", studentCookie)
      .send({ orderId: pendingId, rating: 4 });
    expect(notPickedUp.status).toBe(409);
    expect((notPickedUp.body as { code: string }).code).toBe(
      "FEEDBACK_NOT_ALLOWED",
    );

    // Invalid ratings (0, 6, 3.5) and over-long note (> 280 chars) -> 400
    for (const badRating of [0, 6, 3.5]) {
      const badRes = await request(baseUrl)
        .post("/feedback")
        .set("Cookie", studentCookie)
        .send({ orderId, rating: badRating });
      expect(badRes.status).toBe(400);
    }

    const longNoteRes = await request(baseUrl)
      .post("/feedback")
      .set("Cookie", studentCookie)
      .send({ orderId, rating: 5, note: "a".repeat(281) });
    expect(longNoteRes.status).toBe(400);

    // Role forbidden -> 403
    const hubForbidden = await request(baseUrl)
      .post("/feedback")
      .set("Cookie", hubCookie)
      .send({ orderId, rating: 5 });
    expect(hubForbidden.status).toBe(403);

    // Non-owner -> 404 ORDER_NOT_FOUND
    const nonOwner = await request(baseUrl)
      .post("/feedback")
      .set("Cookie", otherStudent)
      .send({ orderId, rating: 5 });
    expect(nonOwner.status).toBe(404);
    expect((nonOwner.body as { code: string }).code).toBe("ORDER_NOT_FOUND");

    // Happy path with max 280-char note -> 201
    const maxNote = "x".repeat(280);
    const okRes = await request(baseUrl)
      .post("/feedback")
      .set("Cookie", studentCookie)
      .send({ orderId, rating: 5, tag: "ON_TIME", note: maxNote });
    expect(okRes.status).toBe(201);
    const parsed = FeedbackDtoSchema.parse(okRes.body);
    expect(parsed.orderId).toBe(orderId);
    expect(parsed.rating).toBe(5);
    expect(parsed.tag).toBe("ON_TIME");
    expect(parsed.note).toBe(maxNote);
    expect(new Date(parsed.at).toISOString()).toBe(currentNow.toISOString());

    // Duplicate -> 409 FEEDBACK_EXISTS
    const dupRes = await request(baseUrl)
      .post("/feedback")
      .set("Cookie", studentCookie)
      .send({ orderId, rating: 4 });
    expect(dupRes.status).toBe(409);
    expect((dupRes.body as { code: string }).code).toBe("FEEDBACK_EXISTS");
  });

  it("T-FB-02 20 parallel feedback submissions for one order yield 1x 201 and 19x 409 FEEDBACK_EXISTS (never 500)", async () => {
    const { orderId, studentCookie } =
      await createPickedUpOrder("student-fb-race");

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        request(baseUrl)
          .post("/feedback")
          .set("Cookie", studentCookie)
          .send({
            orderId,
            rating: 5,
            tag: "ON_TIME",
            note: `attempt-${i}`,
          }),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const conflicts = responses.filter((r) => r.status === 409);
    const serverErrors = responses.filter((r) => r.status >= 500);

    expect(created).toHaveLength(1);
    expect(conflicts).toHaveLength(19);
    expect(serverErrors).toHaveLength(0);
    for (const conflict of conflicts) {
      expect((conflict.body as { code: string }).code).toBe("FEEDBACK_EXISTS");
    }

    expect(
      await prisma.feedback.count({
        where: { orderId },
      }),
    ).toBe(1);
  });

  it("T-FB-03 feedback note never appears in captured pino logs or GET /metrics/summary response", async () => {
    const { orderId, studentCookie } =
      await createPickedUpOrder("student-fb-priv");
    const secretNote = "PRIVATE_FEEDBACK_NOTE_XYZ_987654";

    const res = await request(baseUrl)
      .post("/feedback")
      .set("Cookie", studentCookie)
      .send({ orderId, rating: 2, tag: "QR_PROBLEM", note: secretNote });
    expect(res.status).toBe(201);

    // Explicitly exercise pino redaction on note / *.note
    logger.info(
      { orderId, note: secretNote, nested: { note: secretNote } },
      "feedback check",
    );

    const summaryRes = await request(baseUrl)
      .get("/metrics/summary")
      .set("Cookie", studentCookie);
    expect(summaryRes.status).toBe(200);
    expect(JSON.stringify(summaryRes.body)).not.toContain(secretNote);
    expect(JSON.stringify(summaryRes.body)).not.toContain(orderId);
    expect(JSON.stringify(summaryRes.body)).not.toContain("student-fb-priv");

    const combinedLogs = logLines.join("\n");
    expect(combinedLogs).not.toContain(secretNote);
  });
});
