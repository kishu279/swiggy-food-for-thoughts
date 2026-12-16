import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { Writable } from "node:stream";
import { OrderStatusPayloadSchema, SOCKET_EVENTS } from "@campus-drop/shared";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import pino from "pino";
import { io as createClient, type Socket } from "socket.io-client";
import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  OffsetClock,
  RedisOffsetClock,
  SimClock,
  systemClock,
} from "../src/clock.js";
import { parseConfig, type AppConfig } from "../src/config.js";
import {
  ensureDemoCampusAndSlots,
  getIstCalendarDate,
} from "../src/domain/maintenance.js";
import { createServer } from "../src/server.js";
import { createLogger } from "../src/logger.js";
import { createRedisClient } from "../src/redis/client.js";
import { normalizeVercelRequestUrl } from "../src/vercel-url.js";
import { MockSwiggyAdapter } from "../src/swiggy/mock.js";
import { validateSmokeOptions } from "../../../scripts/smoke-remote.js";

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_test?schema=public";
const TEST_REDIS_URL = process.env.TEST_REDIS_URL || "redis://localhost:6379/1";
const REPO_ROOT = resolve(import.meta.dirname, "../../..");

const COOKIE_SECRET = "deploy-test-cookie-secret-32-chars-ok";
const QR_SECRET = "deploy-test-qr-secret-32-chars-valid1";
const INTERNAL_TOKEN = "deploy-test-internal-token-32-chars-1";
const STAFF_CODE = "staff-demo-secret-1";

function baseEnv(overrides: Record<string, string | undefined> = {}) {
  const raw: Record<string, string> = {
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DEPLOY_TARGET: "vercel",
    API_BASE_PATH: "/api",
    RISK_TICK_MODE: "lazy",
    DATABASE_URL: TEST_DB_URL,
    REDIS_URL: TEST_REDIS_URL,
    DB_POOL_MAX: "2",
    COOKIE_SECRET,
    QR_SECRET,
    INTERNAL_TOKEN,
    DEMO_STAFF_CODE: STAFF_CODE,
    QR_GRACE_MINUTES: "15",
    HOLD_MINUTES: "15",
    MAX_HOLD_MINUTES: "30",
    MAINTENANCE_SLOT_DAYS: "1",
    SWIGGY_ADAPTER: "mock",
    AI_REDIRECT_ENABLED: "false",
    AI_TIMEOUT_MS: "2000",
    RISK_JOB_INTERVAL_MS: "60000",
    DEMO_CONTROLS: "true",
    DEMO_RESET_ENABLED: "false",
  };
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) {
      delete raw[k];
    } else {
      raw[k] = v;
    }
  }
  return raw;
}

function cookiePair(setCookie: string[] | string | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!first) throw new Error("Expected Set-Cookie header");
  return first.split(";")[0] ?? first;
}

async function connectSocketOnPath(
  baseUrl: string,
  path: string,
  cookie: string,
): Promise<Socket> {
  return new Promise((resolveSocket, reject) => {
    const socket = createClient(baseUrl, {
      path,
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
      extraHeaders: { cookie },
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error("Timed out waiting for socket connect"));
    }, 3000);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolveSocket(socket);
    });
    socket.once("connect_error", (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });
  });
}

describe("Deployment Architecture, Guards & Operational Controls (T-DP-*)", () => {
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
    await prisma.campus.deleteMany();
  });

  it("T-DP-01 mounts HTTP & Socket.IO under API_BASE_PATH, sets Secure cookie in production, and omits CORS when WEB_ORIGIN is unset", async () => {
    const cfg = parseConfig(
      baseEnv({ NODE_ENV: "production", API_BASE_PATH: "/api" }),
    );
    const server = await createServer({
      config: cfg,
      prisma,
      redis,
      swiggy,
      clock: new OffsetClock(systemClock),
      logger,
    });

    await new Promise<void>((resolveListen) => {
      server.httpServer.listen(0, "127.0.0.1", () => resolveListen());
    });
    const addr = server.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const rootHealth = await request(server.app).get("/health");
      expect(rootHealth.status).toBe(404);

      const apiHealth = await request(server.app)
        .get("/api/health")
        .set("Origin", "https://campus-drop.example");
      expect(apiHealth.status).toBe(200);
      expect(apiHealth.body).toMatchObject({
        ok: true,
        deployTarget: "vercel",
        riskTickMode: "lazy",
        staffCodeRequired: true,
      });
      // WEB_ORIGIN is unset -> same-origin mode: no CORS header emitted
      expect(apiHealth.headers["access-control-allow-origin"]).toBeUndefined();

      const login = await request(server.app)
        .post("/api/auth/demo")
        .set("X-Forwarded-Proto", "https")
        .send({ role: "student", studentId: "s-prod" });
      expect(login.status).toBe(204);
      const setCookies = login.headers["set-cookie"] as string[] | undefined;
      expect(setCookies?.[0]).toContain("HttpOnly");
      expect(setCookies?.[0]).toContain("SameSite=Lax");
      expect(setCookies?.[0]).toContain("Secure");

      const socket = await connectSocketOnPath(
        baseUrl,
        "/api/socket.io",
        cookiePair(setCookies),
      );
      expect(socket.connected).toBe(true);
      socket.disconnect();
    } finally {
      await server.realtime.close();
      server.httpServer.close();
    }
  });

  it("T-DP-02 fails fast on production secret guards and never prints secret values", () => {
    const placeholder = "replace-with-cookie-secret-32-plus-chars";
    expect(() =>
      parseConfig(
        baseEnv({ NODE_ENV: "production", COOKIE_SECRET: placeholder }),
      ),
    ).toThrow(/placeholder/i);

    const leakedCandidate = "super-sensitive-equal-secret-32-chars!";
    let errMsg = "";
    try {
      parseConfig(
        baseEnv({
          NODE_ENV: "production",
          COOKIE_SECRET: leakedCandidate,
          QR_SECRET: leakedCandidate,
        }),
      );
    } catch (err) {
      errMsg = err instanceof Error ? err.message : String(err);
    }
    expect(errMsg).toMatch(/distinct/i);
    expect(errMsg).not.toContain(leakedCandidate);

    expect(() =>
      parseConfig(
        baseEnv({
          NODE_ENV: "production",
          DEPLOY_TARGET: "vercel",
          INTERNAL_TOKEN: undefined,
        }),
      ),
    ).toThrow(/INTERNAL_TOKEN/i);

    expect(() =>
      parseConfig(
        baseEnv({
          NODE_ENV: "production",
          DEPLOY_TARGET: "vercel",
          DEMO_STAFF_CODE: undefined,
        }),
      ),
    ).toThrow(/DEMO_STAFF_CODE/i);

    expect(() =>
      parseConfig(
        baseEnv({
          AI_REDIRECT_ENABLED: "true",
          AI_BASE_URL: undefined,
          AI_MODEL: undefined,
          AI_API_KEY: "",
        }),
      ),
    ).toThrow(/AI_BASE_URL/i);
  });

  it("T-DP-03 protects /internal/* with Bearer timingSafeEqual, redacts tokens in logs, runs idempotent maintenance, and gates demo-reset", async () => {
    const logLines: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString("utf8"));
        cb();
      },
    });
    const capturingLogger = pino(
      {
        level: "info",
        redact: [
          "req.headers.authorization",
          "authorization",
          "*.authorization",
          "internalToken",
          "*.internalToken",
          "INTERNAL_TOKEN",
          "*.INTERNAL_TOKEN",
        ],
      },
      sink,
    );

    const cfgLocked = parseConfig(baseEnv({ DEMO_RESET_ENABLED: "false" }));
    const srvLocked = await createServer({
      config: cfgLocked,
      prisma,
      redis,
      swiggy,
      clock: new OffsetClock(systemClock),
      logger: capturingLogger,
    });

    try {
      capturingLogger.info(
        {
          authorization: `Bearer ${INTERNAL_TOKEN}`,
          internalToken: INTERNAL_TOKEN,
        },
        "audit token test",
      );

      const unauth = await request(srvLocked.app).post(
        "/api/internal/maintenance",
      );
      expect(unauth.status).toBe(401);

      const wrong = await request(srvLocked.app)
        .post("/api/internal/maintenance")
        .set("Authorization", "Bearer wrong-token-value");
      expect(wrong.status).toBe(401);

      const resetDisabled = await request(srvLocked.app)
        .post("/api/internal/demo-reset")
        .set("Authorization", `Bearer ${INTERNAL_TOKEN}`);
      expect(resetDisabled.status).toBe(404);

      const m1 = await request(srvLocked.app)
        .post("/api/internal/maintenance")
        .set("Authorization", `Bearer ${INTERNAL_TOKEN}`);
      expect(m1.status).toBe(200);
      expect(m1.body.hubsEnsured).toBe(3);
      expect(m1.body.slotsCreated).toBe(72); // 3 hubs * 2 days * 12 windows

      const m2 = await request(srvLocked.app)
        .post("/api/internal/maintenance")
        .set("Authorization", `Bearer ${INTERNAL_TOKEN}`);
      expect(m2.status).toBe(200);
      expect(m2.body.slotsCreated).toBe(0);

      const joinedLogs = logLines.join("\n");
      expect(joinedLogs).not.toContain(INTERNAL_TOKEN);
    } finally {
      await srvLocked.realtime.close();
      srvLocked.httpServer.close();
    }

    // With DEMO_RESET_ENABLED=true
    const cfgReset = parseConfig(baseEnv({ DEMO_RESET_ENABLED: "true" }));
    const srvReset = await createServer({
      config: cfgReset,
      prisma,
      redis,
      swiggy,
      clock: new OffsetClock(systemClock),
      logger,
    });
    try {
      const resetRes = await request(srvReset.app)
        .post("/api/internal/demo-reset")
        .set("Authorization", `Bearer ${INTERNAL_TOKEN}`);
      expect(resetRes.status).toBe(200);
      expect(resetRes.body.hubsEnsured).toBe(3);
      expect(resetRes.body.slotsCreated).toBe(72);
    } finally {
      await srvReset.realtime.close();
      srvReset.httpServer.close();
    }
  });

  it("T-DP-04 fans out order.status across two independent createServer instances via Redis adapter", async () => {
    const now = new Date("2026-12-14T06:00:00.000Z");
    const clock = new SimClock(now);
    const { slotsCreated } = await ensureDemoCampusAndSlots({
      prisma,
      clock,
      daysAhead: 0,
    });
    expect(slotsCreated).toBe(36);

    const slots = await prisma.slot.findMany({ orderBy: { id: "asc" } });
    const slot = slots[0]!;

    const cfg: AppConfig = parseConfig(baseEnv({ RISK_TICK_MODE: "off" }));
    const serverA = await createServer({
      config: cfg,
      prisma,
      redis,
      swiggy,
      clock,
      logger,
    });
    const serverB = await createServer({
      config: cfg,
      prisma,
      redis,
      swiggy,
      clock,
      logger,
    });

    await Promise.all([
      new Promise<void>((r) =>
        serverA.httpServer.listen(0, "127.0.0.1", () => r()),
      ),
      new Promise<void>((r) =>
        serverB.httpServer.listen(0, "127.0.0.1", () => r()),
      ),
    ]);
    const urlB = `http://127.0.0.1:${(serverB.httpServer.address() as AddressInfo).port}`;

    let sockB: Socket | undefined;
    try {
      const sLogin = await request(serverA.app)
        .post("/api/auth/demo")
        .send({ role: "student", studentId: "s-dp4" });
      expect(sLogin.status).toBe(204);
      const studentCookie = cookiePair(sLogin.headers["set-cookie"]);

      const hLogin = await request(serverA.app)
        .post("/api/auth/demo")
        .send({ role: "hub", staffCode: STAFF_CODE });
      expect(hLogin.status).toBe(204);
      const hubCookie = cookiePair(hLogin.headers["set-cookie"]);

      const orderRes = await request(serverA.app)
        .post("/api/orders")
        .set("Cookie", studentCookie)
        .send({ hubId: slot.hubId, slotId: slot.id, pickupMode: "HUB" });
      expect(orderRes.status).toBe(201);
      const orderId = orderRes.body.id as string;

      sockB = await connectSocketOnPath(urlB, "/api/socket.io", studentCookie);
      await new Promise<void>((resolveJoin, rejectJoin) => {
        sockB!.emit(
          SOCKET_EVENTS.ROOM_JOIN,
          { room: `order:${orderId}` },
          (ack: { ok: boolean }) => {
            if (ack?.ok) resolveJoin();
            else rejectJoin(new Error("room.join rejected"));
          },
        );
      });

      const eventPromise = new Promise<string>((resolveEv, rejectEv) => {
        const t = setTimeout(
          () => rejectEv(new Error("Timed out waiting for cross-instance fan-out")),
          4000,
        );
        sockB!.on(SOCKET_EVENTS.ORDER_STATUS, (raw: unknown) => {
          const parsed = OrderStatusPayloadSchema.safeParse(raw);
          if (parsed.success && parsed.data.orderId === orderId) {
            clearTimeout(t);
            resolveEv(parsed.data.status);
          }
        });
      });

      const assignRes = await request(serverA.app)
        .post(`/api/dispatch/slots/${slot.id}/assign`)
        .set("Cookie", hubCookie)
        .send({ riderId: "r-dp4" });
      expect(assignRes.status).toBe(200);

      await expect(eventPromise).resolves.toBe("ASSIGNED");
    } finally {
      sockB?.disconnect();
      await serverA.realtime.close();
      await serverB.realtime.close();
      serverA.httpServer.close();
      serverB.httpServer.close();
    }
  });

  it("T-DP-05 synchronizes RedisOffsetClock across two independent app instances", async () => {
    const fixedBase = new Date("2026-12-14T08:00:00.000Z");
    const baseClock = new SimClock(fixedBase);
    const clockA = new RedisOffsetClock(baseClock, redis);
    const clockB = new RedisOffsetClock(baseClock, redis);

    const cfg = parseConfig(baseEnv({ DEMO_CONTROLS: "true" }));
    const srvA = await createServer({
      config: cfg,
      prisma,
      redis,
      swiggy,
      clock: clockA,
      logger,
    });
    const srvB = await createServer({
      config: cfg,
      prisma,
      redis,
      swiggy,
      clock: clockB,
      logger,
    });

    try {
      const hLogin = await request(srvA.app)
        .post("/api/auth/demo")
        .send({ role: "hub", staffCode: STAFF_CODE });
      const hubCookie = cookiePair(hLogin.headers["set-cookie"]);

      const advRes = await request(srvA.app)
        .post("/api/demo/clock/advance")
        .set("Cookie", hubCookie)
        .send({ minutes: 35 });
      expect(advRes.status).toBe(200);

      // Any request routed through srvB triggers router clock.sync()
      const healthB = await request(srvB.app).get("/api/health");
      expect(healthB.status).toBe(200);
      expect(clockB.now().toISOString()).toBe("2026-12-14T08:35:00.000Z");
    } finally {
      await srvA.realtime.close();
      await srvB.realtime.close();
      srvA.httpServer.close();
      srvB.httpServer.close();
    }
  });

  it("T-DP-06 gates lazy ticks to at most one per interval under 50 concurrent calls, respects off mode, and keeps HTTP 200 if tick fails", async () => {
    await ensureDemoCampusAndSlots({
      prisma,
      clock: new SimClock(new Date("2026-12-14T06:00:00.000Z")),
      daysAhead: 0,
    });
    const slot = (await prisma.slot.findMany({ orderBy: { id: "asc" } }))[0]!;
    await prisma.group.create({
      data: {
        id: "grp-lazy",
        hubId: slot.hubId,
        slotId: slot.id,
        status: "AT_HUB",
      },
    });
    await prisma.order.create({
      data: {
        id: "ord-lazy",
        studentId: "s-lazy",
        hubId: slot.hubId,
        slotId: slot.id,
        pickupMode: "HUB",
        status: "READY",
        swiggyOrderRef: "MOCK-LAZY",
        holdUntil: new Date("2026-12-14T05:00:00.000Z"),
        readyAt: new Date("2026-12-14T04:40:00.000Z"),
      },
    });

    const tickClock = new SimClock(new Date("2026-12-14T06:30:00.000Z"));
    const cfgLazy = parseConfig(
      baseEnv({ RISK_TICK_MODE: "lazy", RISK_JOB_INTERVAL_MS: "60000" }),
    );
    const srvLazy = await createServer({
      config: cfgLazy,
      prisma,
      redis,
      swiggy,
      clock: tickClock,
      logger,
    });

    try {
      const hLogin = await request(srvLazy.app)
        .post("/api/auth/demo")
        .send({ role: "hub", staffCode: STAFF_CODE });
      const hubCookie = cookiePair(hLogin.headers["set-cookie"]);

      const results = await Promise.all(
        Array.from({ length: 50 }, () =>
          request(srvLazy.app)
            .get("/api/hub/orders")
            .set("Cookie", hubCookie),
        ),
      );
      expect(results.every((r) => r.status === 200)).toBe(true);

      // Give post-response lazy tick up to 1.5s to commit pass-1 FAILED_PICKUP once
      const deadline = Date.now() + 1500;
      let failedCount = 0;
      while (Date.now() < deadline) {
        failedCount = await prisma.metricEvent.count({
          where: { type: "failed_pickup", orderId: "ord-lazy" },
        });
        if (failedCount > 0) break;
        await new Promise((r) => setTimeout(r, 30));
      }
      expect(failedCount).toBe(1);
    } finally {
      await srvLazy.realtime.close();
      srvLazy.httpServer.close();
    }

    // RISK_TICK_MODE=off never runs a tick; failing tick never fails HTTP 200
    await prisma.order.update({
      where: { id: "ord-lazy" },
      data: { status: "READY" },
    });
    await prisma.metricEvent.deleteMany({ where: { orderId: "ord-lazy" } });

    const cfgOff = parseConfig(baseEnv({ RISK_TICK_MODE: "off" }));
    const srvOff = await createServer({
      config: cfgOff,
      prisma,
      redis,
      swiggy,
      clock: tickClock,
      logger,
    });
    try {
      const hLogin = await request(srvOff.app)
        .post("/api/auth/demo")
        .send({ role: "hub", staffCode: STAFF_CODE });
      const hubCookie = cookiePair(hLogin.headers["set-cookie"]);
      const res = await request(srvOff.app)
        .get("/api/hub/orders")
        .set("Cookie", hubCookie);
      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 150));
      const orderAfter = await prisma.order.findUniqueOrThrow({
        where: { id: "ord-lazy" },
      });
      expect(orderAfter.status).toBe("READY");
    } finally {
      await srvOff.realtime.close();
      srvOff.httpServer.close();
    }

    const brokenRedis = createRedisClient("redis://127.0.0.1:6399/1");
    const srvErr = await createServer({
      config: cfgLazy,
      prisma,
      redis: brokenRedis,
      swiggy,
      clock: tickClock,
      logger,
    });
    try {
      const hLogin = await request(srvErr.app)
        .post("/api/auth/demo")
        .send({ role: "hub", staffCode: STAFF_CODE });
      const hubCookie = cookiePair(hLogin.headers["set-cookie"]);
      const res = await request(srvErr.app)
        .get("/api/hub/orders")
        .set("Cookie", hubCookie);
      expect(res.status).toBe(200);
    } finally {
      await srvErr.realtime.close();
      srvErr.httpServer.close();
      brokenRedis.disconnect();
    }
  });

  it("T-DP-07 enforces DEMO_STAFF_CODE for rider/hub using crypto.timingSafeEqual while keeping student login open", async () => {
    const spy = vi.spyOn(crypto, "timingSafeEqual");
    const cfg = parseConfig(baseEnv());
    const srv = await createServer({
      config: cfg,
      prisma,
      redis,
      swiggy,
      clock: new OffsetClock(systemClock),
      logger,
    });

    try {
      const studentOk = await request(srv.app)
        .post("/api/auth/demo")
        .send({ role: "student", studentId: "s-open" });
      expect(studentOk.status).toBe(204);

      const riderMissing = await request(srv.app)
        .post("/api/auth/demo")
        .send({ role: "rider", riderId: "r-1" });
      expect(riderMissing.status).toBe(401);

      const hubWrong = await request(srv.app)
        .post("/api/auth/demo")
        .send({ role: "hub", staffCode: "wrong-code" });
      expect(hubWrong.status).toBe(401);
      expect(hubWrong.body.code).toBe("UNAUTHENTICATED");
      expect(spy).toHaveBeenCalled();

      const callsAfterWrong = spy.mock.calls.length;
      const hubRight = await request(srv.app)
        .post("/api/auth/demo")
        .send({ role: "hub", staffCode: STAFF_CODE });
      expect(hubRight.status).toBe(204);
      expect(spy.mock.calls.length).toBeGreaterThan(callsAfterWrong);
    } finally {
      spy.mockRestore();
      await srv.realtime.close();
      srv.httpServer.close();
    }
  });

  it("T-DP-08 rate-limits per proxy IP with Retry-After, exempts /health, fails open if Redis down, and rejects >100kB bodies", async () => {
    const cfg = parseConfig(baseEnv());
    const srv = await createServer({
      config: cfg,
      prisma,
      redis,
      swiggy,
      clock: new SimClock(new Date("2026-12-14T10:00:00.000Z")),
      logger,
    });

    try {
      for (let i = 0; i < 10; i += 1) {
        const res = await request(srv.app)
          .post("/api/auth/demo")
          .set("X-Forwarded-For", "198.51.100.42")
          .send({ role: "student", studentId: `s-rl-${i}` });
        expect(res.status).toBe(204);
      }

      const limited = await request(srv.app)
        .post("/api/auth/demo")
        .set("X-Forwarded-For", "198.51.100.42")
        .send({ role: "student", studentId: "s-rl-11" });
      expect(limited.status).toBe(429);
      expect(limited.body.code).toBe("RATE_LIMITED");
      expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);

      // Separate client IP is unaffected
      const otherIp = await request(srv.app)
        .post("/api/auth/demo")
        .set("X-Forwarded-For", "198.51.100.99")
        .send({ role: "student", studentId: "s-rl-other" });
      expect(otherIp.status).toBe(204);

      // /health stays exempt
      const health = await request(srv.app)
        .get("/api/health")
        .set("X-Forwarded-For", "198.51.100.42");
      expect(health.status).toBe(200);

      // 100 kB body limit returns 413
      const huge = "x".repeat(120 * 1024);
      const tooLarge = await request(srv.app)
        .post("/api/auth/demo")
        .set("X-Forwarded-For", "198.51.100.77")
        .send({ role: "student", studentId: huge });
      expect(tooLarge.status).toBe(413);
    } finally {
      await srv.realtime.close();
      srv.httpServer.close();
    }

    // Fail open when Redis is unreachable
    const downRedis = createRedisClient("redis://127.0.0.1:6399/1");
    const srvFailOpen = await createServer({
      config: cfg,
      prisma,
      redis: downRedis,
      swiggy,
      clock: new SimClock(new Date("2026-12-14T10:00:00.000Z")),
      logger,
    });
    try {
      const ok = await request(srvFailOpen.app)
        .post("/api/auth/demo")
        .set("X-Forwarded-For", "198.51.100.42")
        .send({ role: "student", studentId: "s-fail-open" });
      expect(ok.status).toBe(204);
    } finally {
      await srvFailOpen.realtime.close();
      srvFailOpen.httpServer.close();
      downRedis.disconnect();
    }
  });

  it("T-DP-09 generates date-relative IST slots idempotently across UTC-vs-IST day and Dec 31 -> Jan 1 year rollover", async () => {
    // 2026-12-31T18:45:00Z === 2027-01-01 00:15 IST
    const utcNow = new Date("2026-12-31T18:45:00.000Z");
    const istClock = new SimClock(utcNow);
    expect(getIstCalendarDate(utcNow)).toEqual({
      year: 2027,
      monthIndex: 0,
      day: 1,
      compactYmd: "20270101",
    });

    const first = await ensureDemoCampusAndSlots({
      prisma,
      clock: istClock,
      daysAhead: 1,
    });
    expect(first.hubsEnsured).toBe(3);
    expect(first.slotsCreated).toBe(72); // 2027-01-01 & 2027-01-02 (3 hubs * 2 days * 12 windows)

    const slots = await prisma.slot.findMany({ orderBy: { id: "asc" } });
    expect(slots.some((s) => s.id.startsWith("hub-gate-20270101-1230"))).toBe(
      true,
    );
    expect(slots.some((s) => s.id.startsWith("hub-gate-20270102-1930"))).toBe(
      true,
    );
    // 2027-01-01 12:30 IST === 2027-01-01T07:00:00.000Z
    const lunch = slots.find((s) => s.id === "hub-gate-20270101-1230");
    expect(lunch?.startsAt.toISOString()).toBe("2027-01-01T07:00:00.000Z");

    const second = await ensureDemoCampusAndSlots({
      prisma,
      clock: istClock,
      daysAhead: 1,
    });
    expect(second.slotsCreated).toBe(0);
  });

  it("T-DP-12 validates smoke-remote safety guards and passes against plain-Node vercel:local bundle without leaking secrets", async () => {
    expect(() =>
      validateSmokeOptions({
        baseUrl: "http://campus-drop.example.com",
        staffCode: STAFF_CODE,
        confirm: "yes",
      }),
    ).toThrow(/HTTPS/i);

    expect(() =>
      validateSmokeOptions({
        baseUrl: "https://campus-drop.example.com",
        staffCode: STAFF_CODE,
        confirm: undefined,
      }),
    ).toThrow(/SMOKE_CONFIRM=yes/);

    // Ensure api/index.mjs and apps/web/dist exist before spawning plain-Node host
    if (!existsSync(resolve(REPO_ROOT, "api/index.mjs"))) {
      execFileSync(process.execPath, ["scripts/build-vercel-api.mjs"], {
        cwd: REPO_ROOT,
        stdio: "inherit",
      });
    }
    if (!existsSync(resolve(REPO_ROOT, "apps/web/dist/index.html"))) {
      execFileSync("pnpm", ["--filter", "@campus-drop/web", "build"], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          VITE_API_URL: "/api",
          VITE_SOCKET_PATH: "/api/socket.io",
          VITE_REALTIME: "auto",
          VITE_DEMO_BANNER: "true",
        },
        stdio: "inherit",
      });
    }

    const hostPort = 3189;
    const hostBaseUrl = `http://127.0.0.1:${hostPort}`;
    const child: ChildProcess = spawn(
      process.execPath,
      ["scripts/vercel-local-host.mjs"],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          PORT: String(hostPort),
          HOST: "127.0.0.1",
          NODE_ENV: "development",
          DEPLOY_TARGET: "vercel",
          API_BASE_PATH: "/api",
          RISK_TICK_MODE: "lazy",
          DATABASE_URL: TEST_DB_URL,
          REDIS_URL: TEST_REDIS_URL,
          COOKIE_SECRET,
          QR_SECRET,
          INTERNAL_TOKEN,
          DEMO_STAFF_CODE: STAFF_CODE,
          DEMO_CONTROLS: "true",
          DEMO_RESET_ENABLED: "false",
          LOG_LEVEL: "silent",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    try {
      const deadline = Date.now() + 15_000;
      let ready = false;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(
            `vercel-local-host exited prematurely (${child.exitCode})`,
          );
        }
        try {
          const r = await fetch(`${hostBaseUrl}/api/health`);
          if (r.ok) {
            ready = true;
            break;
          }
        } catch {
          // retry
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      expect(ready).toBe(true);

      const maintRes = await fetch(`${hostBaseUrl}/api/internal/maintenance`, {
        method: "POST",
        headers: { Authorization: `Bearer ${INTERNAL_TOKEN}` },
      });
      expect(maintRes.status).toBe(200);

      // Verify Vercel rewrite (?__path=$1) path restoration inside api/index.mjs
      const rewrittenHealth = await fetch(
        `${hostBaseUrl}/api/index.mjs?__path=health`,
      );
      expect(rewrittenHealth.status).toBe(200);
      const rewrittenBody = (await rewrittenHealth.json()) as {
        ok: boolean;
        deployTarget: string;
      };
      expect(rewrittenBody.ok).toBe(true);
      expect(rewrittenBody.deployTarget).toBe("vercel");

      const smokeStdout = execFileSync(
        process.execPath,
        ["--import", "tsx", "scripts/smoke-remote.ts"],
        {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            SMOKE_BASE_URL: hostBaseUrl,
            SMOKE_STAFF_CODE: STAFF_CODE,
            SMOKE_CONFIRM: "yes",
          },
          encoding: "utf8",
        },
      );

      expect(smokeStdout).toContain("POST /api/orders");
      expect(smokeStdout).toContain("WS order.status");
      expect(smokeStdout).toContain("POST /api/hub/scan");
      expect(smokeStdout).toContain("POST /api/feedback");
      expect(smokeStdout).not.toContain(STAFF_CODE);
      expect(smokeStdout).not.toContain(INTERNAL_TOKEN);
      expect(smokeStdout).not.toContain(COOKIE_SECRET);
      expect(smokeStdout).not.toContain(QR_SECRET);
      expect(smokeStdout).not.toContain("cd_session=");
    } finally {
      child.kill("SIGTERM");
      await new Promise<void>((r) => {
        if (child.exitCode !== null) r();
        else child.once("exit", () => r());
      });
    }
  });

  it("T-DP-13 normalizes Vercel rewritten URLs across __path, query params, headers, and direct paths", () => {
    const req1 = { url: "/api/index.mjs?__path=auth/demo", headers: {} };
    normalizeVercelRequestUrl(req1, "/api");
    expect(req1.url).toBe("/api/auth/demo");

    const req2 = {
      url: "/api/index.mjs?__path=slots&hubId=hub-gate",
      headers: {},
    };
    normalizeVercelRequestUrl(req2, "/api");
    expect(req2.url).toBe("/api/slots?hubId=hub-gate");

    const req3 = {
      url: "/api/index.mjs?__path=socket.io/&EIO=4&transport=websocket",
      headers: {},
    };
    normalizeVercelRequestUrl(req3, "/api");
    expect(req3.url).toBe("/api/socket.io/?EIO=4&transport=websocket");

    const req4 = { url: "/api/index.mjs?__path=", headers: {} };
    normalizeVercelRequestUrl(req4, "/api");
    expect(req4.url).toBe("/api");

    const req5 = {
      url: "/api/index.mjs",
      headers: { "x-vercel-original-url": "/api/hub/orders" },
    };
    normalizeVercelRequestUrl(req5, "/api");
    expect(req5.url).toBe("/api/hub/orders");

    const req6 = { url: "/api/health", headers: {} };
    normalizeVercelRequestUrl(req6, "/api");
    expect(req6.url).toBe("/api/health");
  });
});
