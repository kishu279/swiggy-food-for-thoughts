import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import pino from "pino";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseConfig, type AppConfig } from "../src/config.js";
import { applyTransition } from "../src/domain/transitions.js";
import { createLogger } from "../src/logger.js";
import {
  issuePickupTokenInTx,
  parseAndVerifySignedToken,
} from "../src/qr/token.js";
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

describe("QR Pickup Tokens & Scan Security", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  let currentNow = new Date("2026-12-06T12:15:00.000Z");
  const clock = { now: () => currentNow };
  const config = makeTestConfig();
  const logger = createLogger("silent");
  const app = createApp({ config, prisma, redis, swiggy, clock, logger });

  const slotEndsAt = new Date("2026-12-06T12:30:00.000Z");

  beforeAll(async () => {
    await prisma.$connect();
    await redis.connect();
  });

  afterAll(async () => {
    await redis.quit();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    currentNow = new Date("2026-12-06T12:15:00.000Z");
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
    await prisma.slot.create({
      data: {
        id: "slot-qr-1",
        hubId: "hub-alpha",
        startsAt: new Date("2026-12-06T12:00:00.000Z"),
        endsAt: slotEndsAt,
        capacity: 20,
      },
    });
  });

  async function loginAs(
    role: "student" | "hub" | "rider",
    id?: string,
  ): Promise<string[]> {
    const body =
      role === "student"
        ? { role, studentId: id ?? "stu-1" }
        : role === "rider"
          ? { role, riderId: id ?? "rider-1" }
          : { role };
    const res = await request(app).post("/auth/demo").send(body).expect(204);
    const cookie = res.headers["set-cookie"];
    return Array.isArray(cookie) ? cookie : cookie ? [cookie] : [];
  }

  async function createReadyOrder(studentId = "stu-1"): Promise<{
    orderId: string;
    groupId: string;
    token: string;
    stuCookie: string[];
    hubCookie: string[];
  }> {
    const stuCookie = await loginAs("student", studentId);
    const riderCookie = await loginAs("rider", "rider-1");
    const hubCookie = await loginAs("hub");

    const orderRes = await request(app)
      .post("/orders")
      .set("Cookie", stuCookie)
      .send({
        hubId: "hub-alpha",
        slotId: "slot-qr-1",
        pickupMode: "HUB",
      })
      .expect(201);

    const orderId = orderRes.body.id as string;
    const groupId = orderRes.body.groupId as string;

    await request(app)
      .post("/dispatch/slots/slot-qr-1/assign")
      .set("Cookie", hubCookie)
      .send({ riderId: "rider-1" })
      .expect(200);

    await request(app)
      .post(`/rider/groups/${groupId}/arrive`)
      .set("Cookie", riderCookie)
      .expect(200);

    await request(app)
      .post(`/hub/orders/${orderId}/ready`)
      .set("Cookie", hubCookie)
      .expect(200);

    const qrRes = await request(app)
      .get(`/orders/${orderId}/qr`)
      .set("Cookie", stuCookie)
      .expect(200);

    return {
      orderId,
      groupId,
      token: qrRes.body.token as string,
      stuCookie,
      hubCookie,
    };
  }

  it("T-QR-01 valid scan -> 200, order PICKED_UP, token usedAt set, group status updates", async () => {
    const { orderId, groupId, token, hubCookie } = await createReadyOrder();

    const scanRes = await request(app)
      .post("/hub/scan")
      .set("Cookie", hubCookie)
      .send({ token })
      .expect(200);

    expect(scanRes.body.id).toBe(orderId);
    expect(scanRes.body.status).toBe("PICKED_UP");
    expect(scanRes.body.pickedUpAt).toBe(currentNow.toISOString());

    const tokenRow = await prisma.pickupToken.findUniqueOrThrow({
      where: { orderId },
    });
    expect(tokenRow.usedAt).not.toBeNull();

    const groupRow = await prisma.group.findUniqueOrThrow({
      where: { id: groupId },
    });
    expect(groupRow.status).toBe("CLOSED");
  });

  it("T-QR-02 second scan of the same token -> 409 TOKEN_USED", async () => {
    const { token, hubCookie } = await createReadyOrder();

    await request(app)
      .post("/hub/scan")
      .set("Cookie", hubCookie)
      .send({ token })
      .expect(200);

    const second = await request(app)
      .post("/hub/scan")
      .set("Cookie", hubCookie)
      .send({ token })
      .expect(409);

    expect(second.body.code).toBe("TOKEN_USED");
  });

  it("T-QR-03 malformed or tampered tokens -> 400 TOKEN_INVALID, never 500", async () => {
    const { token, hubCookie } = await createReadyOrder();
    const [payloadPart, macPart] = token.split(".");
    const tamperedPayload = `${payloadPart!.slice(0, -1)}${payloadPart!.endsWith("A") ? "B" : "A"}.${macPart}`;
    const tamperedMac = `${payloadPart}.${macPart!.slice(0, -1)}${macPart!.endsWith("A") ? "B" : "A"}`;
    const wrongLengthMac = `${payloadPart}.short`;

    const badTokens = [
      tamperedPayload,
      tamperedMac,
      "",
      "singlepart",
      `${payloadPart}.${macPart}.extra`,
      "not!base64.also!bad",
      wrongLengthMac,
    ];

    for (const bad of badTokens) {
      const res = await request(app)
        .post("/hub/scan")
        .set("Cookie", hubCookie)
        .send({ token: bad })
        .expect(400);
      expect(res.body.code).toBe("TOKEN_INVALID");
    }
  });

  it("T-QR-04 expired token (Clock advanced) -> 410 TOKEN_EXPIRED; order stays READY and token unburned", async () => {
    const { orderId, token, hubCookie } = await createReadyOrder();

    // slotEndsAt is 12:30, grace is 15m -> expiresAt is 12:45. Advance to 12:46.
    currentNow = new Date("2026-12-06T12:46:00.000Z");

    const res = await request(app)
      .post("/hub/scan")
      .set("Cookie", hubCookie)
      .send({ token })
      .expect(410);
    expect(res.body.code).toBe("TOKEN_EXPIRED");

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    expect(order.status).toBe("READY");

    const tok = await prisma.pickupToken.findUniqueOrThrow({
      where: { orderId },
    });
    expect(tok.usedAt).toBeNull();
  });

  it("T-QR-05 verify function only: p95 < 100ms over 200 runs", async () => {
    const { token } = await createReadyOrder();
    const samplesMs: number[] = [];

    for (let i = 0; i < 200; i++) {
      const start = performance.now();
      const parsed = parseAndVerifySignedToken(
        token,
        config.QR_SECRET,
        currentNow,
      );
      const elapsed = performance.now() - start;
      expect(parsed.orderId).toBeTruthy();
      samplesMs.push(elapsed);
    }

    const sorted = [...samplesMs].sort((a, b) => a - b);
    const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0;
    const max = sorted[sorted.length - 1] ?? 0;

    const evidenceOut = process.env.EVIDENCE_OUT?.trim();
    const evidenceDir = evidenceOut
      ? isAbsolute(evidenceOut)
        ? evidenceOut
        : resolve(process.cwd(), "../..", evidenceOut)
      : tmpdir();
    mkdirSync(evidenceDir, { recursive: true });
    const report = [
      "T-QR-05 Token verify latency (200 runs)",
      `p50_ms=${p50.toFixed(4)}`,
      `p95_ms=${p95.toFixed(4)}`,
      `max_ms=${max.toFixed(4)}`,
      `runs_ms=${samplesMs.map((n) => n.toFixed(4)).join(",")}`,
      "",
    ].join("\n");
    writeFileSync(resolve(evidenceDir, "P5-qr05-latency.txt"), report, "utf8");

    expect(p95).toBeLessThan(100);
  });

  it("T-QR-05-http POST /hub/scan end-to-end against Postgres: p95 < 100ms over 200 distinct READY orders", async () => {
    const hubCookie = await loginAs("hub");
    const expiresAt = new Date(
      slotEndsAt.getTime() + config.QR_GRACE_MINUTES * 60_000,
    );
    const { signPickupToken } = await import("../src/qr/token.js");

    await prisma.group.create({
      data: {
        id: "grp-bench-1",
        hubId: "hub-alpha",
        slotId: "slot-qr-1",
        status: "AT_HUB",
      },
    });

    const tokens: string[] = [];
    const orderRows = [];
    const tokenRows = [];
    const memberRows = [];
    for (let i = 0; i < 200; i++) {
      const orderId = `ord-bench-${i}`;
      const nonce = `nonce-${String(i).padStart(8, "0")}-abcdef1234567890`;
      orderRows.push({
        id: orderId,
        studentId: `stu-bench-${i}`,
        hubId: "hub-alpha",
        slotId: "slot-qr-1",
        groupId: "grp-bench-1",
        riderId: "rider-1",
        pickupMode: "HUB" as const,
        status: "READY" as const,
        swiggyOrderRef: `SWG-BENCH-${i}`,
        holdUntil: expiresAt,
        readyAt: currentNow,
      });
      tokenRows.push({
        id: `tok-bench-${i}`,
        orderId,
        nonce,
        expiresAt,
      });
      memberRows.push({
        groupId: "grp-bench-1",
        orderId,
        optedIn: false,
      });
      tokens.push(signPickupToken(orderId, nonce, expiresAt, config.QR_SECRET));
    }

    await prisma.order.createMany({ data: orderRows });
    await prisma.pickupToken.createMany({ data: tokenRows });
    await prisma.groupMember.createMany({ data: memberRows });

    const samplesMs: number[] = [];
    for (const token of tokens) {
      const start = performance.now();
      const res = await request(app)
        .post("/hub/scan")
        .set("Cookie", hubCookie)
        .send({ token })
        .expect(200);
      const elapsed = performance.now() - start;
      expect(res.body.status).toBe("PICKED_UP");
      samplesMs.push(elapsed);
    }

    const sorted = [...samplesMs].sort((a, b) => a - b);
    const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0;
    const max = sorted[sorted.length - 1] ?? 0;

    const evidenceOut = process.env.EVIDENCE_OUT?.trim();
    const evidenceDir = evidenceOut
      ? isAbsolute(evidenceOut)
        ? evidenceOut
        : resolve(process.cwd(), "../..", evidenceOut)
      : tmpdir();
    mkdirSync(evidenceDir, { recursive: true });
    const report = [
      "T-QR-05-http POST /hub/scan end-to-end against Postgres (200 distinct READY orders)",
      `p50_ms=${p50.toFixed(4)}`,
      `p95_ms=${p95.toFixed(4)}`,
      `max_ms=${max.toFixed(4)}`,
      `runs_ms=${samplesMs.map((n) => n.toFixed(4)).join(",")}`,
      "",
    ].join("\n");
    writeFileSync(
      resolve(evidenceDir, "P5-qr05-http-latency.txt"),
      report,
      "utf8",
    );

    expect(p95).toBeLessThan(100);
  }, 20000);

  it("T-QR-06 two simultaneous scans -> exactly one 200 and one 409 TOKEN_USED", async () => {
    const { orderId, token, hubCookie } = await createReadyOrder();

    const [r1, r2] = await Promise.all([
      request(app).post("/hub/scan").set("Cookie", hubCookie).send({ token }),
      request(app).post("/hub/scan").set("Cookie", hubCookie).send({ token }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const failed = r1.status === 409 ? r1 : r2;
    expect(failed.body.code).toBe("TOKEN_USED");

    const tokenRow = await prisma.pickupToken.findUniqueOrThrow({
      where: { orderId },
    });
    expect(tokenRow.usedAt).not.toBeNull();

    const orderRow = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    expect(orderRow.status).toBe("PICKED_UP");

    const pickupMetrics = await prisma.metricEvent.findMany({
      where: { orderId, type: "pickup_success" },
    });
    expect(pickupMetrics).toHaveLength(1);
  });

  it("T-QR-07 token re-issue invalidates old token and new token works", async () => {
    const { orderId, token: oldToken, hubCookie } = await createReadyOrder();

    const reissued = await prisma.$transaction((tx) =>
      issuePickupTokenInTx(tx, {
        orderId,
        slotEndsAt,
        graceMinutes: config.QR_GRACE_MINUTES,
        secret: config.QR_SECRET,
      }),
    );

    const oldScan = await request(app)
      .post("/hub/scan")
      .set("Cookie", hubCookie)
      .send({ token: oldToken })
      .expect(400);
    expect(oldScan.body.code).toBe("TOKEN_INVALID");

    const newScan = await request(app)
      .post("/hub/scan")
      .set("Cookie", hubCookie)
      .send({ token: reissued.token })
      .expect(200);
    expect(newScan.body.status).toBe("PICKED_UP");
  });

  it("T-QR-08 scan when order is no longer READY -> 409 ORDER_NOT_READY and token is NOT burned", async () => {
    const { orderId, token, hubCookie } = await createReadyOrder();

    await prisma.$transaction((tx) =>
      applyTransition(tx, { id: orderId, status: "READY" }, "flag_failed", {
        now: currentNow,
      }),
    );

    const scanRes = await request(app)
      .post("/hub/scan")
      .set("Cookie", hubCookie)
      .send({ token })
      .expect(409);
    expect(scanRes.body.code).toBe("ORDER_NOT_READY");

    const tok = await prisma.pickupToken.findUniqueOrThrow({
      where: { orderId },
    });
    expect(tok.usedAt).toBeNull();
  });

  it("T-QR-09 logs during scan must never contain the token string", async () => {
    const { token, hubCookie } = await createReadyOrder();
    const chunks: string[] = [];
    const stream = new PassThrough();
    stream.on("data", (chunk: Buffer) => {
      chunks.push(chunk.toString("utf8"));
    });

    const spyLogger = pino(
      {
        level: "info",
        redact: [
          "req.headers.cookie",
          "req.headers.authorization",
          "token",
          "*.token",
        ],
      },
      stream,
    );
    const spyApp = createApp({
      config,
      prisma,
      redis,
      swiggy,
      clock,
      logger: spyLogger,
    });

    // Simulate a log call that accidentally includes token + the scan route
    spyLogger.info({ token, body: { token } }, "Scanning pickup token");
    await request(spyApp)
      .post("/hub/scan")
      .set("Cookie", hubCookie)
      .send({ token })
      .expect(200);

    const allLogs = chunks.join("\n");
    expect(allLogs).not.toContain(token);
  });
});
