export type ErrorCode =
  | "VALIDATION_ERROR"
  | "ILLEGAL_TRANSITION"
  | "SLOT_FULL"
  | "NOT_FOUND"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "CONFLICT"
  | "TOKEN_USED"
  | "TOKEN_EXPIRED"
  | "TOKEN_INVALID"
  | "SWIGGY_UNAVAILABLE"
  | "SWIGGY_REJECTED"
  | "SWIGGY_TIMEOUT"
  | "NOT_SUPPORTED"
  | "INTERNAL_ERROR";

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
