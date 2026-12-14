export const ERROR_CODES = [
  "VALIDATION_ERROR",
  "PICKUP_MODE_UNSUPPORTED",
  "SLOT_HUB_MISMATCH",
  "UNAUTHENTICATED",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "HUB_NOT_FOUND",
  "SLOT_NOT_FOUND",
  "RESTAURANT_NOT_FOUND",
  "ORDER_NOT_FOUND",
  "NOT_FOUND",
  "ILLEGAL_TRANSITION",
  "INVALID_ITEMS",
  "SLOT_FULL",
  "CONFLICT",
  "TOKEN_USED",
  "TOKEN_EXPIRED",
  "TOKEN_INVALID",
  "ORDER_NOT_READY",
  "FEEDBACK_NOT_ALLOWED",
  "FEEDBACK_EXISTS",
  "SWIGGY_REJECTED",
  "SWIGGY_UNAVAILABLE",
  "SWIGGY_TIMEOUT",
  "REDIS_UNAVAILABLE",
  "RATE_LIMITED",
  "NOT_SUPPORTED",
  "INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class DomainError extends Error {
  public readonly code: ErrorCode;
  public readonly details?: unknown;

  public constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
