import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import {
  type GroupUpdatedPayload,
  GroupUpdatedPayloadSchema,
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

async function connectSocket(
  baseUrl: string,
  cookie?: string,
): Promise<Socket> {
  return new Promise((resolveSocket, reject) => {
    const socket = createClient(baseUrl, {
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
      ...(cookie ? { extraHeaders: { cookie } } : {}),
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error("Timed out connecting socket"));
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

async function joinRoom(
  socket: Socket,
  room: string,
): Promise<{ ok: boolean; room?: string; code?: string; message?: string }> {
  return new Promise((resolveAck, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out joining room ${room}`));
    }, 3000);
    socket.emit(
      SOCKET_EVENTS.ROOM_JOIN,
      { room },
      (ack: {
        ok: boolean;
        room?: string;
        code?: string;
        message?: string;
      }) => {
        clearTimeout(timer);
        resolveAck(ack);
      },
    );
  });
}

function waitForEvent<T>(
  socket: Socket,
  eventName: string,
  predicate: (raw: unknown) => T | null,
  timeoutMs = 3000,
): Promise<T> {
  return new Promise((resolveEvent, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`Timed out waiting for ${eventName}`));
    }, timeoutMs);

    const onEvent = (raw: unknown) => {
      const matched = predicate(raw);
      if (matched !== null) {
        clearTimeout(timer);
        socket.off(eventName, onEvent);
        resolveEvent(matched);
      }
    };

    socket.on(eventName, onEvent);
  });
}

describe("Realtime Socket.io & Fan-out", () => {
  const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(TEST_REDIS_URL);
  const swiggy = new MockSwiggyAdapter();
  const fixedNow = new Date("2026-12-06T11:30:00.000Z");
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
        id: "slot-rt-1",
        hubId: "hub-alpha",
        startsAt: new Date("2026-12-06T12:00:00.000Z"),
        endsAt: new Date("2026-12-06T12:30:00.000Z"),
        capacity: 150,
      },
    });
  });

  async function loginCookie(
    role: "student" | "hub" | "rider",
    studentId?: string,
  ): Promise<string> {
    const res = await request(baseUrl)
      .post("/auth/demo")
      .send(role === "student" ? { role, studentId } : { role })
      .expect(204);
    return cookiePair(res.headers["set-cookie"]);
  }

  it("T-RT-01 two group clients receive the same order.status, p95 < 1000ms over 50 runs", async () => {
    const stu1Cookie = await loginCookie("student", "stu-1");
    const stu2Cookie = await loginCookie("student", "stu-2");
    const hubCookie = await loginCookie("hub");

    const s1 = await connectSocket(baseUrl, stu1Cookie);
    const s2 = await connectSocket(baseUrl, stu2Cookie);

    try {
      const latenciesMs: number[] = [];

      for (let i = 0; i < 50; i++) {
        const slotId = `slot-lat-${i}`;
        await prisma.slot.create({
          data: {
            id: slotId,
            hubId: "hub-alpha",
            startsAt: new Date("2026-12-06T12:00:00.000Z"),
            endsAt: new Date("2026-12-06T12:30:00.000Z"),
            capacity: 10,
          },
        });

        const o1 = await request(baseUrl)
          .post("/orders")
          .set("Cookie", stu1Cookie)
          .send({
            hubId: "hub-alpha",
            slotId,
            pickupMode: "HUB",
            swiggyOrderRef: `SWG-LAT-1-${i}`,
          })
          .expect(201);

        const o2 = await request(baseUrl)
          .post("/orders")
          .set("Cookie", stu2Cookie)
          .send({
            hubId: "hub-alpha",
            slotId,
            pickupMode: "HUB",
            swiggyOrderRef: `SWG-LAT-2-${i}`,
          })
          .expect(201);

        const groupId = o1.body.groupId as string;
        const order1Id = o1.body.id as string;
        expect(o2.body.groupId).toBe(groupId);

        const ack1 = await joinRoom(s1, `group:${groupId}`);
        const ack2 = await joinRoom(s2, `group:${groupId}`);
        expect(ack1.ok).toBe(true);
        expect(ack2.ok).toBe(true);

        const wait1 = waitForEvent<OrderStatusPayload>(
          s1,
          SOCKET_EVENTS.ORDER_STATUS,
          (raw) => {
            const parsed = OrderStatusPayloadSchema.safeParse(raw);
            if (
              parsed.success &&
              parsed.data.orderId === order1Id &&
              parsed.data.status === "ASSIGNED"
            ) {
              return parsed.data;
            }
            return null;
          },
        );
        const wait2 = waitForEvent<OrderStatusPayload>(
          s2,
          SOCKET_EVENTS.ORDER_STATUS,
          (raw) => {
            const parsed = OrderStatusPayloadSchema.safeParse(raw);
            if (
              parsed.success &&
              parsed.data.orderId === order1Id &&
              parsed.data.status === "ASSIGNED"
            ) {
              return parsed.data;
            }
            return null;
          },
        );

        const startedAt = performance.now();
        await request(baseUrl)
          .post(`/dispatch/slots/${slotId}/assign`)
          .set("Cookie", hubCookie)
          .send({ riderId: "rider-1" })
          .expect(200);

        const [ev1, ev2] = await Promise.all([wait1, wait2]);
        const elapsed = performance.now() - startedAt;
        expect(ev1.status).toBe("ASSIGNED");
        expect(ev2.status).toBe("ASSIGNED");
        latenciesMs.push(elapsed);
      }

      const sorted = [...latenciesMs].sort((a, b) => a - b);
      const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
      const p95Index = Math.ceil(sorted.length * 0.95) - 1;
      const p95 = sorted[p95Index] ?? 0;
      const max = sorted[sorted.length - 1] ?? 0;

      const report = [
        `T-RT-01 Realtime fan-out latency (50 runs, HTTP dispatch -> both group clients)`,
        `p50_ms=${p50.toFixed(2)}`,
        `p95_ms=${p95.toFixed(2)}`,
        `max_ms=${max.toFixed(2)}`,
        `runs_ms=${latenciesMs.map((n) => n.toFixed(2)).join(",")}`,
        "",
      ].join("\n");

      const evidenceOut = process.env.EVIDENCE_OUT?.trim();
      const evidenceDir = evidenceOut
        ? isAbsolute(evidenceOut)
          ? evidenceOut
          : resolve(process.cwd(), "../..", evidenceOut)
        : tmpdir();
      mkdirSync(evidenceDir, { recursive: true });
      const evidencePath = resolve(evidenceDir, "P4-rt-latency.txt");
      writeFileSync(evidencePath, report, "utf8");

      expect(p95).toBeLessThan(1000);
    } finally {
      s1.disconnect();
      s2.disconnect();
    }
  }, 20000);

  it("T-RT-02 a client outside the group receives nothing", async () => {
    const stu1Cookie = await loginCookie("student", "stu-1");
    const stu3Cookie = await loginCookie("student", "stu-3");
    const hubCookie = await loginCookie("hub");

    await prisma.slot.create({
      data: {
        id: "slot-rt-other",
        hubId: "hub-alpha",
        startsAt: new Date("2026-12-06T13:00:00.000Z"),
        endsAt: new Date("2026-12-06T13:30:00.000Z"),
        capacity: 10,
      },
    });

    const o1 = await request(baseUrl)
      .post("/orders")
      .set("Cookie", stu1Cookie)
      .send({
        hubId: "hub-alpha",
        slotId: "slot-rt-1",
        pickupMode: "HUB",
        swiggyOrderRef: "SWG-ISO-1",
      })
      .expect(201);

    const o3 = await request(baseUrl)
      .post("/orders")
      .set("Cookie", stu3Cookie)
      .send({
        hubId: "hub-alpha",
        slotId: "slot-rt-other",
        pickupMode: "HUB",
        swiggyOrderRef: "SWG-ISO-3",
      })
      .expect(201);

    const s1 = await connectSocket(baseUrl, stu1Cookie);
    const s3 = await connectSocket(baseUrl, stu3Cookie);

    try {
      const ack1 = await joinRoom(s1, `group:${o1.body.groupId}`);
      const ack3 = await joinRoom(s3, `group:${o3.body.groupId}`);
      expect(ack1.ok).toBe(true);
      expect(ack3.ok).toBe(true);

      let outsiderReceived = false;
      s3.on(SOCKET_EVENTS.ORDER_STATUS, () => {
        outsiderReceived = true;
      });
      s3.on(SOCKET_EVENTS.GROUP_UPDATED, () => {
        outsiderReceived = true;
      });

      const wait1 = waitForEvent<OrderStatusPayload>(
        s1,
        SOCKET_EVENTS.ORDER_STATUS,
        (raw) => {
          const parsed = OrderStatusPayloadSchema.safeParse(raw);
          return parsed.success && parsed.data.status === "ASSIGNED"
            ? parsed.data
            : null;
        },
      );

      await request(baseUrl)
        .post("/dispatch/slots/slot-rt-1/assign")
        .set("Cookie", hubCookie)
        .send({ riderId: "rider-2" })
        .expect(200);

      await wait1;
      await new Promise((r) => setTimeout(r, 100));
      expect(outsiderReceived).toBe(false);
    } finally {
      s1.disconnect();
      s3.disconnect();
    }
  });

  it("T-RT-03 joining a room the user may not access is rejected and unauthenticated connect fails", async () => {
    await expect(connectSocket(baseUrl)).rejects.toThrow(/UNAUTHENTICATED/);

    const stu1Cookie = await loginCookie("student", "stu-1");
    const stu2Cookie = await loginCookie("student", "stu-2");

    const o1 = await request(baseUrl)
      .post("/orders")
      .set("Cookie", stu1Cookie)
      .send({
        hubId: "hub-alpha",
        slotId: "slot-rt-1",
        pickupMode: "HUB",
        swiggyOrderRef: "SWG-AUTH-1",
      })
      .expect(201);

    const s2 = await connectSocket(baseUrl, stu2Cookie);
    try {
      const orderAck = await joinRoom(s2, `order:${o1.body.id}`);
      expect(orderAck.ok).toBe(false);
      expect(orderAck.code).toBe("FORBIDDEN");

      const groupAck = await joinRoom(s2, `group:${o1.body.groupId}`);
      expect(groupAck.ok).toBe(false);
      expect(groupAck.code).toBe("FORBIDDEN");

      const hubAck = await joinRoom(s2, "hub:hub-alpha");
      expect(hubAck.ok).toBe(false);
      expect(hubAck.code).toBe("FORBIDDEN");
    } finally {
      s2.disconnect();
    }
  });

  it("T-RT-04 group.updated fans out on second member join and dispatch", async () => {
    const stu1Cookie = await loginCookie("student", "stu-1");
    const stu2Cookie = await loginCookie("student", "stu-2");

    const o1 = await request(baseUrl)
      .post("/orders")
      .set("Cookie", stu1Cookie)
      .send({
        hubId: "hub-alpha",
        slotId: "slot-rt-1",
        pickupMode: "HUB",
        swiggyOrderRef: "SWG-FAN-1",
      })
      .expect(201);

    const groupId = o1.body.groupId as string;
    const s1 = await connectSocket(baseUrl, stu1Cookie);

    try {
      const ack = await joinRoom(s1, `group:${groupId}`);
      expect(ack.ok).toBe(true);

      const waitCount2 = waitForEvent<GroupUpdatedPayload>(
        s1,
        SOCKET_EVENTS.GROUP_UPDATED,
        (raw) => {
          const parsed = GroupUpdatedPayloadSchema.safeParse(raw);
          return parsed.success &&
            parsed.data.groupId === groupId &&
            parsed.data.memberCount === 2
            ? parsed.data
            : null;
        },
      );

      await request(baseUrl)
        .post("/orders")
        .set("Cookie", stu2Cookie)
        .send({
          hubId: "hub-alpha",
          slotId: "slot-rt-1",
          pickupMode: "HUB",
          swiggyOrderRef: "SWG-FAN-2",
        })
        .expect(201);

      const update = await waitCount2;
      expect(update.status).toBe("FORMING");
      expect(update.memberCount).toBe(2);
    } finally {
      s1.disconnect();
    }
  });
});
