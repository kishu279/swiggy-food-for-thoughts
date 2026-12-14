import { DomainError, type ErrorCode } from "@campus-drop/shared";
import type { NextFunction, Request, Response } from "express";
import type { Logger } from "pino";
import { ZodError } from "zod";

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  PICKUP_MODE_UNSUPPORTED: 400,
  SLOT_HUB_MISMATCH: 400,
  INVALID_ITEMS: 400,
  TOKEN_INVALID: 400,
  UNAUTHENTICATED: 401,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  HUB_NOT_FOUND: 404,
  SLOT_NOT_FOUND: 404,
  RESTAURANT_NOT_FOUND: 404,
  ORDER_NOT_FOUND: 404,
  NOT_FOUND: 404,
  ILLEGAL_TRANSITION: 409,
  SLOT_FULL: 409,
  CONFLICT: 409,
  TOKEN_USED: 409,
  ORDER_NOT_READY: 409,
  FEEDBACK_NOT_ALLOWED: 409,
  FEEDBACK_EXISTS: 409,
  TOKEN_EXPIRED: 410,
  SWIGGY_REJECTED: 422,
  NOT_SUPPORTED: 501,
  SWIGGY_UNAVAILABLE: 502,
  REDIS_UNAVAILABLE: 503,
  SWIGGY_TIMEOUT: 504,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

export function mapErrorToHttp(err: unknown): {
  status: number;
  code: string;
  message: string;
} {
  if (err instanceof DomainError) {
    return {
      status: STATUS_BY_CODE[err.code],
      code: err.code,
      message: err.message,
    };
  }
  if (
    typeof err === "object" &&
    err !== null &&
    ((err as { type?: unknown }).type === "entity.too.large" ||
      (err as { status?: unknown }).status === 413)
  ) {
    return {
      status: 413,
      code: "VALIDATION_ERROR",
      message: "Request body exceeds size limit",
    };
  }
  if (
    typeof err === "object" &&
    err !== null &&
    (err as { type?: unknown }).type === "entity.parse.failed"
  ) {
    return {
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Malformed JSON request body",
    };
  }
  if (err instanceof ZodError) {
    const summary = err.issues
      .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
      .join("; ");
    return {
      status: 400,
      code: "VALIDATION_ERROR",
      message: summary || "Validation failed",
    };
  }
  return {
    status: 500,
    code: "INTERNAL",
    message: "Internal server error",
  };
}

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({
    code: "NOT_FOUND",
    message: "Route not found",
  });
}

export function createErrorHandler(logger: Logger) {
  return (
    err: unknown,
    _req: Request,
    res: Response,
    _next: NextFunction,
  ): void => {
    void _next;
    const mapped = mapErrorToHttp(err);
    if (mapped.status >= 500) {
      logger.error({ err, code: mapped.code }, "Unhandled server error");
    }
    res.status(mapped.status).json({
      code: mapped.code,
      message: mapped.message,
    });
  };
}
