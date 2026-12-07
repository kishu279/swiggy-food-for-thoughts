import type { AddressInfo } from "node:net";
import {
  type OrderStatusPayload,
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

describe("Rider Arrival & Demo Auth", () => {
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
        id: "slot-rd-1",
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

  it("T-RD-01 rider arrive transitions only caller orders, is idempotent, rejects student, and emits order.status", async () => {
    // Rider login without riderId -> 400 VALIDATION_ERROR
    const badLogin = await request(baseUrl)
      .post("/auth/demo")
      .send({ role: "rider" })
      .expect(400);
    expect(badLogin.body.code).toBe("VALIDATION_ERROR");

    const stu1Cookie = await loginCookie("student", "stu-1");
    const stu2Cookie = await loginCookie("student", "stu-2");
    const hubCookie = await loginCookie("hub");
    const rider1Cookie = await loginCookie("rider", "rider-1");

    const o1 = await request(baseUrl)
      .post("/orders")
      .set("Cookie", stu1Cookie)
      .send({ hubId: "hub-alpha", slotId: "slot-rd-1", pickupMode: "HUB" })
      .expect(201);

    const o2 = await request(baseUrl)
      .post("/orders")
      .set("Cookie", stu2Cookie)
      .send({ hubId: "hub-alpha", slotId: "slot-rd-1", pickupMode: "HUB" })
      .expect(201);

    const groupId = o1.body.groupId as string;

    await request(baseUrl)
      .post("/dispatch/slots/slot-rd-1/assign")
      .set("Cookie", hubCookie)
      .send({ riderId: "rider-1" })
      .expect(200);

    // Re-assign o2 to rider-2 so only o1 belongs to rider-1
    await prisma.order.update({
      where: { id: o2.body.id as string },
      data: { riderId: "rider-2" },
    });

    // Unknown group -> 404
    await request(baseUrl)
      .post("/rider/groups/grp-missing/arrive")
      .set("Cookie", rider1Cookie)
      .expect(404);

    // Student gets 403
    await request(baseUrl)
      .post(`/rider/groups/${groupId}/arrive`)
      .set("Cookie", stu1Cookie)
      .expect(403);

    // Connect student socket and join group room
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

      const received: OrderStatusPayload[] = [];
      const gotAtHub = new Promise<void>((resolveEvent, rejectEvent) => {
        const timer = setTimeout(
          () => rejectEvent(new Error("Timed out waiting for AT_HUB")),
          3000,
        );
        socket.on(SOCKET_EVENTS.ORDER_STATUS, (raw: unknown) => {
          const parsed = OrderStatusPayloadSchema.safeParse(raw);
          if (parsed.success) {
            received.push(parsed.data);
            if (
              parsed.data.orderId === o1.body.id &&
              parsed.data.status === "AT_HUB"
            ) {
              clearTimeout(timer);
              resolveEvent();
            }
          }
        });
      });

      const firstArrive = await request(baseUrl)
        .post(`/rider/groups/${groupId}/arrive`)
        .set("Cookie", rider1Cookie)
        .expect(200);
      expect(firstArrive.body).toEqual({ transitioned: 1 });

      await gotAtHub;
      expect(
        received.some((e) => e.orderId === o1.body.id && e.status === "AT_HUB"),
      ).toBe(true);

      // Verify o2 (rider-2) remained ASSIGNED
      const o2Row = await prisma.order.findUniqueOrThrow({
        where: { id: o2.body.id as string },
      });
      expect(o2Row.status).toBe("ASSIGNED");

      // Second call is idempotent -> transitioned: 0
      const secondArrive = await request(baseUrl)
        .post(`/rider/groups/${groupId}/arrive`)
        .set("Cookie", rider1Cookie)
        .expect(200);
      expect(secondArrive.body).toEqual({ transitioned: 0 });
    } finally {
      socket.disconnect();
    }
  });
});
