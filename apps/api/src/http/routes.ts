import {
  AssignSlotInputSchema,
  CreateOrderInputSchema,
  DomainError,
  GetSlotsQuerySchema,
  HubDtoSchema,
  JoinGroupInputSchema,
} from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import { Router, type NextFunction, type Response } from "express";
import type { Logger } from "pino";
import type { Clock } from "../clock.js";
import type { AppConfig } from "../config.js";
import { assignSlotBatch } from "../dispatch/batch.js";
import type { EventBus } from "../domain/events.js";
import { getGroupForSession, joinGroup } from "../domain/groups.js";
import { arriveAtHubForGroup, listGroupsForRider } from "../domain/rider.js";
import {
  cancelOrder,
  createOrder,
  getOrderForSession,
  listOrdersForStudent,
} from "../domain/orders.js";
import { listSlotsForHub } from "../domain/slots.js";
import type { CampusRedis } from "../redis/client.js";
import type { SwiggyPort } from "../swiggy/port.js";
import {
  createDemoAuthHandler,
  requireRole,
  type AuthenticatedRequest,
} from "./auth.js";

export interface RouterDeps {
  config: AppConfig;
  prisma: PrismaClient;
  redis: CampusRedis;
  swiggy: SwiggyPort;
  clock: Clock;
  logger: Logger;
  eventBus?: EventBus;
}

export function createApiRouter(deps: RouterDeps): Router {
  const router = Router();

  router.post("/auth/demo", createDemoAuthHandler(deps.config));

  router.get(
    "/hubs",
    requireRole(deps.config, "student"),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const hubs = await deps.prisma.hub.findMany({
          orderBy: { id: "asc" },
        });
        res.status(200).json(hubs.map((h) => HubDtoSchema.parse(h)));
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/slots",
    requireRole(deps.config, "student", "rider", "hub"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const query = GetSlotsQuerySchema.parse(req.query);
        const slots = await listSlotsForHub(
          deps.prisma,
          deps.redis,
          query.hubId,
        );
        res.status(200).json(slots);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/orders",
    requireRole(deps.config, "student"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const studentId = req.session?.studentId;
        if (!studentId) {
          throw new DomainError("UNAUTHENTICATED", "Student session required");
        }
        const orders = await listOrdersForStudent(deps.prisma, studentId);
        res.status(200).json(orders);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/orders",
    requireRole(deps.config, "student"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const input = CreateOrderInputSchema.parse(req.body);
        const studentId = req.session?.studentId;
        if (!studentId) {
          throw new DomainError("UNAUTHENTICATED", "Student session required");
        }
        const order = await createOrder(
          {
            prisma: deps.prisma,
            redis: deps.redis,
            swiggy: deps.swiggy,
            clock: deps.clock,
            config: deps.config,
            logger: deps.logger,
            ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
          },
          input,
          studentId,
        );
        res.status(201).json(order);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/orders/:id/cancel",
    requireRole(deps.config, "student"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const studentId = req.session?.studentId;
        if (!studentId) {
          throw new DomainError("UNAUTHENTICATED", "Student session required");
        }
        const orderId = String(req.params.id ?? "");
        const order = await cancelOrder(
          {
            prisma: deps.prisma,
            redis: deps.redis,
            swiggy: deps.swiggy,
            clock: deps.clock,
            config: deps.config,
            logger: deps.logger,
            ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
          },
          orderId,
          studentId,
        );
        res.status(200).json(order);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/orders/:id",
    requireRole(deps.config, "student", "rider", "hub"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const session = req.session;
        if (!session) {
          throw new DomainError("UNAUTHENTICATED", "Session required");
        }
        const orderId = String(req.params.id ?? "");
        const order = await getOrderForSession(deps.prisma, orderId, session);
        res.status(200).json(order);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/groups/:id/join",
    requireRole(deps.config, "student"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const studentId = req.session?.studentId;
        if (!studentId) {
          throw new DomainError("UNAUTHENTICATED", "Student session required");
        }
        const input = JoinGroupInputSchema.parse(req.body);
        const groupId = String(req.params.id ?? "");
        const group = await joinGroup(
          deps.prisma,
          groupId,
          input.orderId,
          studentId,
        );
        res.status(200).json(group);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/groups/:id",
    requireRole(deps.config, "student", "rider", "hub"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const session = req.session;
        if (!session) {
          throw new DomainError("UNAUTHENTICATED", "Session required");
        }
        const groupId = String(req.params.id ?? "");
        const group = await getGroupForSession(deps.prisma, groupId, session);
        res.status(200).json(group);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/dispatch/slots/:slotId/assign",
    requireRole(deps.config, "hub"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const input = AssignSlotInputSchema.parse(req.body);
        const slotId = String(req.params.slotId ?? "");
        const result = await assignSlotBatch(
          {
            prisma: deps.prisma,
            clock: deps.clock,
            logger: deps.logger,
            ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
          },
          slotId,
          input.riderId,
        );
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/rider/groups",
    requireRole(deps.config, "rider"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const riderId = req.session?.riderId;
        if (!riderId) {
          throw new DomainError("UNAUTHENTICATED", "Rider session required");
        }
        const groups = await listGroupsForRider(deps.prisma, riderId);
        res.status(200).json(groups);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/rider/groups/:id/arrive",
    requireRole(deps.config, "rider"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const riderId = req.session?.riderId;
        if (!riderId) {
          throw new DomainError("UNAUTHENTICATED", "Rider session required");
        }
        const groupId = String(req.params.id ?? "");
        const result = await arriveAtHubForGroup(
          {
            prisma: deps.prisma,
            clock: deps.clock,
            logger: deps.logger,
            ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
          },
          { groupId, riderId },
        );
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
