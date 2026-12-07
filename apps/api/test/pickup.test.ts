import type { AddressInfo } from "node:net";
import {
  type OrderStatus,
  OrderStatusPayloadSchema,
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

function cookiePair(setCookieHeader: string[] | string | undefined): string {
  const first = Array.isArray(setCookieHeader)
    ? setCookieHeader[0]
    : setCookieHeader;
  if (!first) {
    throw new Error("Expected set-cookie header");
  }
  return first.split(";")[0] ?? first;
}

describe("Hub Ready, Student QR & End-to-End Pickup", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  const fixedNow = new Date("2026-12-06T12:15:00.000Z");
  const clock = { now: () => fixedNow };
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
        id: "slot-hb-1",
        hubId: "hub-alpha",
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

  it("T-HB-01 hub ready requires AT_HUB; /orders/:id/qr enforces READY and ownership", async () => {
    const stu1Cookie = await loginCookie("student", "stu-1");
    const stu2Cookie = await loginCookie("student", "stu-2");
    const riderCookie = await loginCookie("rider", "rider-1");
    const hubCookie = await loginCookie("hub");

    const orderRes = await request(baseUrl)
      .post("/orders")
      .set("Cookie", stu1Cookie)
      .send({ hubId: "hub-alpha", slotId: "slot-hb-1", pickupMode: "HUB" })
      .expect(201);

    const orderId = orderRes.body.id as string;
    const groupId = orderRes.body.groupId as string;

    // Ready before AT_HUB -> 409 ILLEGAL_TRANSITION
    const earlyReady = await request(baseUrl)
      .post(`/hub/orders/${orderId}/ready`)
      .set("Cookie", hubCookie)
      .expect(409);
    expect(earlyReady.body.code).toBe("ILLEGAL_TRANSITION");

    // Student /qr before READY -> 409 ORDER_NOT_READY
    const earlyQr = await request(baseUrl)
      .get(`/orders/${orderId}/qr`)
      .set("Cookie", stu1Cookie)
      .expect(409);
    expect(earlyQr.body.code).toBe("ORDER_NOT_READY");

    // Another student gets 404
    const otherQr = await request(baseUrl)
      .get(`/orders/${orderId}/qr`)
      .set("Cookie", stu2Cookie)
      .expect(404);
    expect(otherQr.body.code).toBe("ORDER_NOT_FOUND");

    await request(baseUrl)
      .post("/dispatch/slots/slot-hb-1/assign")
      .set("Cookie", hubCookie)
      .send({ riderId: "rider-1" })
      .expect(200);

    await request(baseUrl)
      .post(`/rider/groups/${groupId}/arrive`)
      .set("Cookie", riderCookie)
      .expect(200);

    const readyRes = await request(baseUrl)
      .post(`/hub/orders/${orderId}/ready`)
      .set("Cookie", hubCookie)
      .expect(200);
    expect(readyRes.body.status).toBe("READY");

    const qrRes = await request(baseUrl)
      .get(`/orders/${orderId}/qr`)
      .set("Cookie", stu1Cookie)
      .expect(200);
    expect(typeof qrRes.body.token).toBe("string");
    expect(qrRes.body.expiresAt).toBe("2026-12-06T12:45:00.000Z");
  });

  it("T-E2E-API-01 full happy path emits ASSIGNED, AT_HUB, READY, PICKED_UP in order and closes group", async () => {
    const stu1Cookie = await loginCookie("student", "stu-1");
    const riderCookie = await loginCookie("rider", "rider-1");
    const hubCookie = await loginCookie("hub");

    const orderRes = await request(baseUrl)
      .post("/orders")
      .set("Cookie", stu1Cookie)
      .send({ hubId: "hub-alpha", slotId: "slot-hb-1", pickupMode: "HUB" })
      .expect(201);

    const orderId = orderRes.body.id as string;
    const groupId = orderRes.body.groupId as string;

    const socket: Socket = await new Promise((resolveSocket, reject) => {
      const s = createClient(baseUrl, {
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
        extraHeaders: { cookie: stu1Cookie },
      });
      s.once("connect", () => resolveSocket(s));
      s.once("connect_error", reject);
    });

    try {
      await new Promise<void>((resolveJoin, rejectJoin) => {
        socket.emit(
          SOCKET_EVENTS.ROOM_JOIN,
          { room: `group:${groupId}` },
          (ack: { ok: boolean }) => {
            if (ack.ok) resolveJoin();
            else rejectJoin(new Error("room.join failed"));
          },
        );
      });

      const statuses: OrderStatus[] = [];
      const doneAll = new Promise<void>((resolveDone, rejectDone) => {
        const timer = setTimeout(
          () => rejectDone(new Error("Timed out waiting for PICKED_UP")),
          4000,
        );
        socket.on(SOCKET_EVENTS.ORDER_STATUS, (raw: unknown) => {
          const parsed = OrderStatusPayloadSchema.safeParse(raw);
          if (parsed.success && parsed.data.orderId === orderId) {
            statuses.push(parsed.data.status);
            if (parsed.data.status === "PICKED_UP") {
              clearTimeout(timer);
              resolveDone();
            }
          }
        });
      });

      await request(baseUrl)
        .post("/dispatch/slots/slot-hb-1/assign")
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
        .set("Cookie", stu1Cookie)
        .expect(200);

      await request(baseUrl)
        .post("/hub/scan")
        .set("Cookie", hubCookie)
        .send({ token: qrRes.body.token })
        .expect(200);

      await doneAll;
      expect(statuses).toEqual(["ASSIGNED", "AT_HUB", "READY", "PICKED_UP"]);

      const groupRes = await request(baseUrl)
        .get(`/groups/${groupId}`)
        .set("Cookie", stu1Cookie)
        .expect(200);
      expect(groupRes.body.status).toBe("CLOSED");
    } finally {
      socket.disconnect();
    }
  });
});
