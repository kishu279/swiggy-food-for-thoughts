import {
  type GroupUpdatedPayload,
  type OrderStatusPayload,
  type RiskRedirectPayload,
  RoomJoinPayloadSchema,
  SOCKET_EVENTS,
} from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import { createAdapter } from "@socket.io/redis-adapter";
import type { Server as HttpServer } from "node:http";
import { Redis } from "ioredis";
import type { Logger } from "pino";
import { Server } from "socket.io";
import type { AppConfig } from "../config.js";
import type {
  EventBus,
  GroupUpdatedEvent,
  OrderStatusEvent,
  RiskRedirectEvent,
} from "../domain/events.js";
import {
  type DemoSession,
  SESSION_COOKIE_NAME,
  extractCookie,
  verifySessionToken,
} from "../http/auth.js";

export interface RoomJoinAck {
  ok: boolean;
  room?: string;
  code?: "VALIDATION_ERROR" | "FORBIDDEN";
  message?: string;
}

interface ServerToClientEvents {
  [SOCKET_EVENTS.ORDER_STATUS]: (payload: OrderStatusPayload) => void;
  [SOCKET_EVENTS.GROUP_UPDATED]: (payload: GroupUpdatedPayload) => void;
  [SOCKET_EVENTS.RISK_REDIRECT]: (payload: RiskRedirectPayload) => void;
}

interface ClientToServerEvents {
  [SOCKET_EVENTS.ROOM_JOIN]: (
    payload: unknown,
    ack?: (res: RoomJoinAck) => void,
  ) => void;
}

interface SocketData {
  session: DemoSession;
}

export interface RealtimeHandle {
  io: Server<
    ClientToServerEvents,
    ServerToClientEvents,
    Record<string, never>,
    SocketData
  >;
  eventBus: EventBus;
  close(): Promise<void>;
}

function parseRoom(
  room: string,
): { kind: "order" | "group" | "hub"; id: string } | null {
  if (room.startsWith("order:")) {
    return { kind: "order", id: room.slice("order:".length) };
  }
  if (room.startsWith("group:")) {
    return { kind: "group", id: room.slice("group:".length) };
  }
  if (room.startsWith("hub:")) {
    return { kind: "hub", id: room.slice("hub:".length) };
  }
  return null;
}

async function canJoinRoom(
  prisma: PrismaClient,
  session: DemoSession,
  room: string,
): Promise<boolean> {
  const parsed = parseRoom(room);
  if (!parsed || parsed.id.length === 0) {
    return false;
  }

  if (parsed.kind === "hub") {
    return session.role === "hub";
  }

  if (parsed.kind === "group") {
    if (session.role === "hub" || session.role === "rider") {
      return true;
    }
    if (!session.studentId) {
      return false;
    }
    const membership = await prisma.order.findFirst({
      where: {
        groupId: parsed.id,
        studentId: session.studentId,
      },
      select: { id: true },
    });
    return membership !== null;
  }

  // parsed.kind === "order"
  if (session.role !== "student" || !session.studentId) {
    return false;
  }
  const order = await prisma.order.findUnique({
    where: { id: parsed.id },
    select: { studentId: true },
  });
  return order !== null && order.studentId === session.studentId;
}

const PUBLISH_FLUSH_TIMEOUT_MS = 500;

export class SocketEventBus implements EventBus {
  constructor(
    private readonly io: Server<
      ClientToServerEvents,
      ServerToClientEvents,
      Record<string, never>,
      SocketData
    >,
    private readonly pubClient?: Redis,
  ) {}

  publishOrderStatus(event: OrderStatusEvent): void {
    const payload: OrderStatusPayload = {
      orderId: event.orderId,
      status: event.status,
      at: event.at.toISOString(),
    };
    let target = this.io.to(`order:${event.orderId}`).to(`hub:${event.hubId}`);
    if (event.groupId) {
      target = target.to(`group:${event.groupId}`);
    }
    target.emit(SOCKET_EVENTS.ORDER_STATUS, payload);
  }

  publishGroupUpdated(event: GroupUpdatedEvent): void {
    const payload: GroupUpdatedPayload = {
      groupId: event.groupId,
      memberCount: event.memberCount,
      status: event.status,
      ...(event.etaMinutes !== undefined
        ? { etaMinutes: event.etaMinutes }
        : {}),
    };
    this.io
      .to(`group:${event.groupId}`)
      .emit(SOCKET_EVENTS.GROUP_UPDATED, payload);
  }

  publishRiskRedirect(event: RiskRedirectEvent): void {
    const payload: RiskRedirectPayload = {
      orderId: event.orderId,
      action: event.action,
      message: event.message,
    };
    this.io
      .to(`order:${event.orderId}`)
      .emit(SOCKET_EVENTS.RISK_REDIRECT, payload);
  }

  async flush(logger: Logger): Promise<void> {
    if (!this.pubClient) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.pubClient.ping(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("Realtime Redis publish flush timed out"));
          }, PUBLISH_FLUSH_TIMEOUT_MS);
        }),
      ]);
    } catch (err) {
      logger.warn({ err }, "Failed or timed out flushing Socket.IO Redis pub");
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}

export async function createRealtimeServer(
  httpServer: HttpServer,
  deps: {
    config: AppConfig;
    prisma: PrismaClient;
    logger: Logger;
  },
): Promise<RealtimeHandle> {
  const pubClient = new Redis(deps.config.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: null,
  });
  const subClient = pubClient.duplicate({
    lazyConnect: true,
    maxRetriesPerRequest: null,
  });

  pubClient.on("error", (err) => {
    deps.logger.error({ err }, "Socket.io Redis pubClient error");
  });
  subClient.on("error", (err) => {
    deps.logger.error({ err }, "Socket.io Redis subClient error");
  });

  await Promise.all([pubClient.connect(), subClient.connect()]);

  const socketPath = `${deps.config.API_BASE_PATH}/socket.io`;
  const io = new Server<
    ClientToServerEvents,
    ServerToClientEvents,
    Record<string, never>,
    SocketData
  >(httpServer, {
    path: socketPath,
    ...(deps.config.WEB_ORIGIN
      ? {
          cors: {
            origin: deps.config.WEB_ORIGIN,
            credentials: true,
          },
        }
      : {}),
  });

  io.adapter(createAdapter(pubClient, subClient));

  io.use((socket, next) => {
    const token = extractCookie(
      socket.handshake.headers.cookie,
      SESSION_COOKIE_NAME,
    );
    if (!token) {
      next(new Error("UNAUTHENTICATED"));
      return;
    }
    const session = verifySessionToken(token, deps.config.COOKIE_SECRET);
    if (!session) {
      next(new Error("UNAUTHENTICATED"));
      return;
    }
    socket.data.session = session;
    next();
  });

  io.on("connection", (socket) => {
    socket.on(
      SOCKET_EVENTS.ROOM_JOIN,
      (rawPayload: unknown, ack?: (res: RoomJoinAck) => void) => {
        const respond = (res: RoomJoinAck) => {
          if (typeof ack === "function") {
            ack(res);
          }
        };

        const parsed = RoomJoinPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          respond({
            ok: false,
            code: "VALIDATION_ERROR",
            message: parsed.error.issues.map((i) => i.message).join("; "),
          });
          return;
        }

        const { room } = parsed.data;
        void canJoinRoom(deps.prisma, socket.data.session, room)
          .then(async (allowed) => {
            if (!allowed) {
              respond({
                ok: false,
                code: "FORBIDDEN",
                message: "Access to room denied",
              });
              return;
            }
            await socket.join(room);
            respond({ ok: true, room });
          })
          .catch((err: unknown) => {
            deps.logger.error({ err, room }, "Failed to authorize room.join");
            respond({
              ok: false,
              code: "FORBIDDEN",
              message: "Access to room denied",
            });
          });
      },
    );
  });

  const eventBus = new SocketEventBus(io, pubClient);

  return {
    io,
    eventBus,
    async close() {
      await io.close();
      await Promise.allSettled([pubClient.quit(), subClient.quit()]);
    },
  };
}
