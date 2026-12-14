import * as crypto from "node:crypto";
import {
  DemoAuthInputSchema,
  DomainError,
  type DemoRole,
} from "@campus-drop/shared";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AppConfig } from "../config.js";

export const SESSION_COOKIE_NAME = "cd_session";

export interface DemoSession {
  role: DemoRole;
  studentId?: string;
  riderId?: string;
}

export interface AuthenticatedRequest extends Request {
  session?: DemoSession;
}

function signPayload(payloadB64: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(payloadB64)
    .digest("base64url");
}

export function constantTimeSecretMatch(
  provided: string,
  expected: string,
): boolean {
  const hashA = crypto
    .createHmac("sha256", "campus-drop-secret-compare")
    .update(provided, "utf8")
    .digest();
  const hashB = crypto
    .createHmac("sha256", "campus-drop-secret-compare")
    .update(expected, "utf8")
    .digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function createSessionToken(
  session: DemoSession,
  secret: string,
): string {
  const payloadB64 = Buffer.from(JSON.stringify(session), "utf8").toString(
    "base64url",
  );
  const sig = signPayload(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(
  token: string,
  secret: string,
): DemoSession | null {
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!payloadB64 || !sig) return null;

  const expectedSig = signPayload(payloadB64, secret);
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const raw = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as unknown;
    const parsed = DemoAuthInputSchema.safeParse(raw);
    if (!parsed.success) return null;
    if (parsed.data.role === "student" && parsed.data.studentId !== undefined) {
      return { role: parsed.data.role, studentId: parsed.data.studentId };
    }
    if (parsed.data.role === "rider" && parsed.data.riderId !== undefined) {
      return { role: parsed.data.role, riderId: parsed.data.riderId };
    }
    return { role: parsed.data.role };
  } catch {
    return null;
  }
}

export function extractCookie(
  cookieHeader: string | undefined,
  name: string,
): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return undefined;
}

export function createDemoAuthHandler(config: AppConfig): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      const input = DemoAuthInputSchema.parse(req.body);
      if (input.role !== "student" && config.DEMO_STAFF_CODE !== undefined) {
        if (
          !input.staffCode ||
          !constantTimeSecretMatch(input.staffCode, config.DEMO_STAFF_CODE)
        ) {
          throw new DomainError("UNAUTHENTICATED", "Invalid demo credentials");
        }
      }

      const session: DemoSession =
        input.role === "student"
          ? { role: "student", studentId: input.studentId ?? "student-1" }
          : input.role === "rider"
            ? {
                role: "rider",
                ...(input.riderId ? { riderId: input.riderId } : {}),
              }
            : { role: input.role };

      const token = createSessionToken(session, config.COOKIE_SECRET);
      res.cookie(SESSION_COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: config.NODE_ENV === "production",
      });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };
}

export function createLogoutHandler(config: AppConfig): RequestHandler {
  return (_req: Request, res: Response): void => {
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: config.NODE_ENV === "production",
    });
    res.status(204).end();
  };
}

export function requireRole(
  config: AppConfig,
  ...roles: readonly DemoRole[]
): RequestHandler {
  return (
    req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction,
  ): void => {
    const rawToken = extractCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    if (!rawToken) {
      next(new DomainError("UNAUTHENTICATED", "Authentication required"));
      return;
    }
    const session = verifySessionToken(rawToken, config.COOKIE_SECRET);
    if (!session) {
      next(new DomainError("UNAUTHENTICATED", "Invalid session cookie"));
      return;
    }
    if (!roles.includes(session.role)) {
      next(new DomainError("FORBIDDEN", "Insufficient role permissions"));
      return;
    }
    req.session = session;
    next();
  };
}

export function requireInternalToken(config: AppConfig): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const expected = config.INTERNAL_TOKEN;
    const header = req.headers.authorization;
    if (!expected || !header) {
      next(new DomainError("UNAUTHENTICATED", "Unauthorized"));
      return;
    }
    const spaceIdx = header.indexOf(" ");
    if (spaceIdx <= 0) {
      next(new DomainError("UNAUTHENTICATED", "Unauthorized"));
      return;
    }
    const scheme = header.slice(0, spaceIdx);
    const provided = header.slice(spaceIdx + 1);
    if (scheme !== "Bearer" || provided.length === 0) {
      next(new DomainError("UNAUTHENTICATED", "Unauthorized"));
      return;
    }
    if (!constantTimeSecretMatch(provided, expected)) {
      next(new DomainError("UNAUTHENTICATED", "Unauthorized"));
      return;
    }
    next();
  };
}
