import {
  AssignSlotInputSchema,
  CreateFeedbackSchema,
  CreateOrderInputSchema,
  DemoClockAdvanceInputSchema,
  DomainError,
  GetSlotsQuerySchema,
  HealthDtoSchema,
  HubDtoSchema,
  JoinGroupInputSchema,
  MetricsSummaryQuerySchema,
  PickupQrDtoSchema,
  ScanTokenInputSchema,
} from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import { Router, type NextFunction, type Response } from "express";
import type { Logger } from "pino";
import { type Clock, isAdvanceableClock } from "../clock.js";
import type { AppConfig } from "../config.js";
import { assignSlotBatch } from "../dispatch/batch.js";
import type { EventBus } from "../domain/events.js";
import { submitFeedback } from "../domain/feedback.js";
import { getGroupForSession, joinGroup } from "../domain/groups.js";
import { resetAndReseedDemo, runMaintenance } from "../domain/maintenance.js";
import { getMetricsSummary } from "../domain/metrics.js";
import {
  listHubOrders,
  markOrderReady,
  scanPickupToken,
} from "../domain/hub.js";
import { arriveAtHubForGroup, listGroupsForRider } from "../domain/rider.js";
import {
  cancelOrder,
  createOrder,
  getOrderForSession,
  listOrdersForStudent,
} from "../domain/orders.js";
import { listSlotsForHub } from "../domain/slots.js";
import { getPickupTokenForOrder } from "../qr/token.js";
import type { CampusRedis } from "../redis/client.js";
import {
  type RiskMessageDrafter,
  runRiskTick,
  scheduleLazyTickAfterResponse,
} from "../risk/tick.js";
import type { SwiggyPort } from "../swiggy/port.js";
import {
  createDemoAuthHandler,
  createLogoutHandler,
  requireInternalToken,
  requireRole,
  type AuthenticatedRequest,
} from "./auth.js";
import { createIpRateLimiter } from "./rate-limit.js";

export interface RouterDeps {
  config: AppConfig;
  prisma: PrismaClient;
  redis: CampusRedis;
  swiggy: SwiggyPort;
  clock: Clock;
  logger: Logger;
  eventBus?: EventBus;
  drafter?: RiskMessageDrafter;
  rateLimitEnabled?: boolean;
}

export function createApiRouter(deps: RouterDeps): Router {
  const router = Router();
  const rateLimitEnabled =
    deps.rateLimitEnabled ??
    (deps.config.DEPLOY_TARGET === "vercel" ||
      deps.config.NODE_ENV === "production");

  const authRateLimiter = createIpRateLimiter({
    redis: deps.redis,
    clock: deps.clock,
    logger: deps.logger,
    bucket: "auth-demo",
    maxRequests: 10,
    windowSeconds: 60,
    enabled: rateLimitEnabled,
  });
  const orderRateLimiter = createIpRateLimiter({
    redis: deps.redis,
    clock: deps.clock,
    logger: deps.logger,
    bucket: "orders-create",
    maxRequests: 20,
    windowSeconds: 60,
    enabled: rateLimitEnabled,
  });
  const scanRateLimiter = createIpRateLimiter({
    redis: deps.redis,
    clock: deps.clock,
    logger: deps.logger,
    bucket: "hub-scan",
    maxRequests: 60,
    windowSeconds: 60,
    enabled: rateLimitEnabled,
  });

  if (deps.clock.sync) {
    router.use((_req, _res, next) => {
      void deps.clock.sync!().then(
        () => next(),
        () => next(),
      );
    });
  }

  router.get("/health", (_req, res) => {
    res.status(200).json(
      HealthDtoSchema.parse({
        ok: true,
        demoControls: deps.config.DEMO_CONTROLS,
        deployTarget: deps.config.DEPLOY_TARGET,
        riskTickMode: deps.config.RISK_TICK_MODE,
        staffCodeRequired: Boolean(deps.config.DEMO_STAFF_CODE),
      }),
    );
  });

  router.post(
    "/auth/demo",
    authRateLimiter,
    createDemoAuthHandler(deps.config),
  );
  router.post("/auth/logout", createLogoutHandler(deps.config));

  router.get(
    "/restaurants",
    requireRole(deps.config, "student", "rider", "hub"),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const restaurants = await deps.swiggy.listRestaurants();
        res.status(200).json(restaurants);
      } catch (err) {
        next(err);
      }
    },
  );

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
        const orders = await listOrdersForStudent(
          deps.prisma,
          studentId,
          deps.swiggy,
        );
        res.status(200).json(orders);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/orders",
    orderRateLimiter,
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
        const order = await getOrderForSession(
          deps.prisma,
          orderId,
          session,
          deps.swiggy,
        );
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
        await scheduleLazyTickAfterResponse({
          prisma: deps.prisma,
          redis: deps.redis,
          config: deps.config,
          clock: deps.clock,
          logger: deps.logger,
          ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
          ...(deps.drafter ? { drafter: deps.drafter } : {}),
        });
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

  router.get(
    "/orders/:id/qr",
    requireRole(deps.config, "student"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const studentId = req.session?.studentId;
        if (!studentId) {
          throw new DomainError("UNAUTHENTICATED", "Student session required");
        }
        const orderId = String(req.params.id ?? "");
        const qr = await getPickupTokenForOrder(deps.prisma, {
          orderId,
          studentId,
          secret: deps.config.QR_SECRET,
          now: deps.clock.now(),
        });
        res.status(200).json(PickupQrDtoSchema.parse(qr));
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/hub/orders",
    requireRole(deps.config, "hub"),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const orders = await listHubOrders(deps.prisma, deps.swiggy);
        res.status(200).json(orders);
        await scheduleLazyTickAfterResponse({
          prisma: deps.prisma,
          redis: deps.redis,
          config: deps.config,
          clock: deps.clock,
          logger: deps.logger,
          ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
          ...(deps.drafter ? { drafter: deps.drafter } : {}),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/hub/orders/:id/ready",
    requireRole(deps.config, "hub"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const orderId = String(req.params.id ?? "");
        const order = await markOrderReady(
          {
            prisma: deps.prisma,
            config: deps.config,
            clock: deps.clock,
            logger: deps.logger,
            swiggy: deps.swiggy,
            ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
          },
          orderId,
        );
        res.status(200).json(order);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/hub/scan",
    scanRateLimiter,
    requireRole(deps.config, "hub"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const input = ScanTokenInputSchema.parse(req.body);
        const order = await scanPickupToken(
          {
            prisma: deps.prisma,
            config: deps.config,
            clock: deps.clock,
            logger: deps.logger,
            swiggy: deps.swiggy,
            ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
          },
          input.token,
        );
        res.status(200).json(order);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/feedback",
    requireRole(deps.config, "student"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const studentId = req.session?.studentId;
        if (!studentId) {
          throw new DomainError("UNAUTHENTICATED", "Student session required");
        }
        const input = CreateFeedbackSchema.parse(req.body);
        const feedback = await submitFeedback(
          { prisma: deps.prisma, clock: deps.clock },
          {
            studentId,
            orderId: input.orderId,
            rating: input.rating,
            tag: input.tag,
            note: input.note,
          },
        );
        res.status(201).json(feedback);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/metrics/summary",
    requireRole(deps.config, "student", "rider", "hub"),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const query = MetricsSummaryQuerySchema.parse(req.query);
        const summary = await getMetricsSummary(deps.prisma, query);
        res.status(200).json(summary);
      } catch (err) {
        next(err);
      }
    },
  );

  if (deps.config.DEMO_CONTROLS) {
    router.post(
      "/demo/clock/advance",
      requireRole(deps.config, "hub"),
      async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
        try {
          const input = DemoClockAdvanceInputSchema.parse(req.body);
          if (!isAdvanceableClock(deps.clock)) {
            throw new DomainError(
              "NOT_SUPPORTED",
              "Server clock does not support offset advancement",
            );
          }
          const now = await deps.clock.advanceMinutes(input.minutes);
          res.status(200).json({ now: now.toISOString() });
        } catch (err) {
          next(err);
        }
      },
    );

    router.post(
      "/demo/risk/tick",
      requireRole(deps.config, "hub"),
      async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
        try {
          const result = await runRiskTick({
            prisma: deps.prisma,
            redis: deps.redis,
            config: deps.config,
            clock: deps.clock,
            logger: deps.logger,
            ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
            ...(deps.drafter ? { drafter: deps.drafter } : {}),
          });
          res.status(200).json(result);
        } catch (err) {
          next(err);
        }
      },
    );
  }

  router.post(
    "/internal/maintenance",
    requireInternalToken(deps.config),
    async (_req, res: Response, next: NextFunction) => {
      try {
        const result = await runMaintenance({
          prisma: deps.prisma,
          redis: deps.redis,
          clock: deps.clock,
          daysAhead: deps.config.MAINTENANCE_SLOT_DAYS,
        });
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/internal/risk-tick",
    requireInternalToken(deps.config),
    async (_req, res: Response, next: NextFunction) => {
      try {
        if (deps.config.RISK_TICK_MODE === "off") {
          res.status(200).json({
            skipped: true,
            failedCount: 0,
            warnedCount: 0,
            redirectedCount: 0,
          });
          return;
        }
        const result = await runRiskTick({
          prisma: deps.prisma,
          redis: deps.redis,
          config: deps.config,
          clock: deps.clock,
          logger: deps.logger,
          ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
          ...(deps.drafter ? { drafter: deps.drafter } : {}),
        });
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  if (deps.config.DEMO_RESET_ENABLED) {
    router.post(
      "/internal/demo-reset",
      requireInternalToken(deps.config),
      async (_req, res: Response, next: NextFunction) => {
        try {
          const result = await resetAndReseedDemo({
            prisma: deps.prisma,
            redis: deps.redis,
            clock: deps.clock,
            daysAhead: deps.config.MAINTENANCE_SLOT_DAYS,
          });
          res.status(200).json(result);
        } catch (err) {
          next(err);
        }
      },
    );
  }

  return router;
}
