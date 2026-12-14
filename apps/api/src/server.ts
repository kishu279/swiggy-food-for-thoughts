import {
  createServer as createHttpServer,
  type Server as HttpServer,
} from "node:http";
import type { Express } from "express";
import { createApp, type AppDeps } from "./app.js";
import { type EventBus, noopEventBus } from "./domain/events.js";
import {
  createRealtimeServer,
  type RealtimeHandle,
} from "./realtime/socket.js";

export interface ServerInstance {
  app: Express;
  httpServer: HttpServer;
  io: RealtimeHandle["io"];
  realtime: RealtimeHandle;
}

/**
 * Builds the Express app, Node HTTP server, and Socket.IO realtime server
 * without binding a port or starting background timers/boot reconciliation.
 */
export async function createServer(
  deps: Omit<AppDeps, "eventBus">,
): Promise<ServerInstance> {
  let activeBus: EventBus = noopEventBus;
  const lazyBus: EventBus = {
    publishOrderStatus: (event) => activeBus.publishOrderStatus(event),
    publishGroupUpdated: (event) => activeBus.publishGroupUpdated(event),
    publishRiskRedirect: (event) => activeBus.publishRiskRedirect(event),
    flush: (logger) =>
      activeBus.flush ? activeBus.flush(logger) : Promise.resolve(),
  };

  const app = createApp({ ...deps, eventBus: lazyBus });
  const httpServer = createHttpServer(app);
  const realtime = await createRealtimeServer(httpServer, {
    config: deps.config,
    prisma: deps.prisma,
    logger: deps.logger,
  });
  activeBus = realtime.eventBus;

  return { app, httpServer, io: realtime.io, realtime };
}
