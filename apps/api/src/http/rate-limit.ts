import { DomainError } from "@campus-drop/shared";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { Logger } from "pino";
import type { Clock } from "../clock.js";
import type { CampusRedis } from "../redis/client.js";

export interface IpRateLimiterOptions {
  redis: CampusRedis;
  clock: Clock;
  logger: Logger;
  bucket: string;
  maxRequests: number;
  windowSeconds: number;
  enabled: boolean;
}

export function createIpRateLimiter(
  opts: IpRateLimiterOptions,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!opts.enabled) {
      next();
      return;
    }

    const nowMs = opts.clock.now().getTime();
    const windowIndex = Math.floor(nowMs / (opts.windowSeconds * 1000));
    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    const key = `ratelimit:${opts.bucket}:${windowIndex}:${clientIp}`;

    void opts.redis
      .incr(key)
      .then(async (count) => {
        if (count === 1) {
          await opts.redis.expire(key, opts.windowSeconds);
        }
        if (count > opts.maxRequests) {
          const elapsedInWindow = Math.floor(
            (nowMs / 1000) % opts.windowSeconds,
          );
          const retryAfter = Math.max(1, opts.windowSeconds - elapsedInWindow);
          res.setHeader("Retry-After", String(retryAfter));
          next(
            new DomainError(
              "RATE_LIMITED",
              "Too many requests; please wait and try again.",
            ),
          );
          return;
        }
        next();
      })
      .catch((err: unknown) => {
        opts.logger.warn(
          { err, bucket: opts.bucket },
          "Rate limiter failed open due to Redis error",
        );
        next();
      });
  };
}
