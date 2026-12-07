import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DomainError, type OrderStatus } from "@campus-drop/shared";
import type { Prisma, PrismaClient } from "@prisma/client";

export interface ParsedPickupToken {
  orderId: string;
  nonce: string;
  expUnix: number;
  expiresAt: Date;
}

export function signPickupToken(
  orderId: string,
  nonce: string,
  expiresAt: Date,
  secret: string,
): string {
  const expUnix = Math.floor(expiresAt.getTime() / 1000);
  const payloadPart = Buffer.from(
    `${orderId}.${nonce}.${expUnix}`,
    "utf8",
  ).toString("base64url");
  const macPart = createHmac("sha256", secret)
    .update(payloadPart)
    .digest("base64url");
  return `${payloadPart}.${macPart}`;
}

export function parseAndVerifySignedToken(
  token: string,
  secret: string,
  now: Date,
): ParsedPickupToken {
  if (typeof token !== "string" || token.length === 0) {
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }
  const [payloadPart, macPart] = parts;
  if (!payloadPart || !macPart) {
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }

  let providedMac: Buffer;
  let expectedMac: Buffer;
  try {
    providedMac = Buffer.from(macPart, "base64url");
    if (providedMac.toString("base64url") !== macPart) {
      throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
    }
    expectedMac = createHmac("sha256", secret).update(payloadPart).digest();
  } catch (err) {
    if (err instanceof DomainError) {
      throw err;
    }
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }

  // Check lengths before timingSafeEqual (which throws on unequal lengths)
  if (providedMac.length !== expectedMac.length) {
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }
  if (!timingSafeEqual(providedMac, expectedMac)) {
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }

  let decodedPayload: string;
  try {
    const payloadBuf = Buffer.from(payloadPart, "base64url");
    if (payloadBuf.toString("base64url") !== payloadPart) {
      throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
    }
    decodedPayload = payloadBuf.toString("utf8");
  } catch (err) {
    if (err instanceof DomainError) {
      throw err;
    }
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }

  const fields = decodedPayload.split(".");
  if (fields.length !== 3) {
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }
  const [orderId, nonce, expStr] = fields;
  if (!orderId || !nonce || !expStr || !/^\d+$/.test(expStr)) {
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }

  const expUnix = Number(expStr);
  if (!Number.isSafeInteger(expUnix)) {
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }

  const expiresAt = new Date(expUnix * 1000);
  if (now.getTime() > expiresAt.getTime()) {
    throw new DomainError("TOKEN_EXPIRED", "Pickup token expired");
  }

  return { orderId, nonce, expUnix, expiresAt };
}

export async function issuePickupTokenInTx(
  tx: Prisma.TransactionClient,
  input: {
    orderId: string;
    slotEndsAt: Date;
    graceMinutes: number;
    secret: string;
  },
): Promise<{ token: string; expiresAt: Date }> {
  const existing = await tx.pickupToken.findUnique({
    where: { orderId: input.orderId },
    select: { usedAt: true },
  });
  if (existing?.usedAt !== null && existing?.usedAt !== undefined) {
    throw new DomainError("TOKEN_USED", "Pickup token already used");
  }

  const expiresAt = new Date(
    input.slotEndsAt.getTime() + input.graceMinutes * 60_000,
  );
  const nonce = randomBytes(16).toString("hex");

  await tx.pickupToken.upsert({
    where: { orderId: input.orderId },
    create: {
      id: `tok-${input.orderId}`,
      orderId: input.orderId,
      nonce,
      expiresAt,
    },
    update: {
      nonce,
      expiresAt,
    },
  });

  return {
    token: signPickupToken(input.orderId, nonce, expiresAt, input.secret),
    expiresAt,
  };
}

export async function getPickupTokenForOrder(
  prisma: PrismaClient,
  input: {
    orderId: string;
    studentId: string;
    secret: string;
    now: Date;
  },
): Promise<{ token: string; expiresAt: string }> {
  const order = await prisma.order.findUnique({
    where: { id: input.orderId },
    select: {
      id: true,
      studentId: true,
      status: true,
      pickupToken: {
        select: { nonce: true, expiresAt: true, usedAt: true },
      },
    },
  });

  if (!order || order.studentId !== input.studentId) {
    throw new DomainError(
      "ORDER_NOT_FOUND",
      `Order "${input.orderId}" not found`,
    );
  }
  if (order.status !== "READY") {
    throw new DomainError(
      "ORDER_NOT_READY",
      `Order "${input.orderId}" is not ready for pickup`,
    );
  }
  if (!order.pickupToken) {
    throw new DomainError(
      "ORDER_NOT_READY",
      `Pickup token not issued for "${input.orderId}"`,
    );
  }
  if (order.pickupToken.usedAt !== null) {
    throw new DomainError("TOKEN_USED", "Pickup token already used");
  }
  if (input.now.getTime() > order.pickupToken.expiresAt.getTime()) {
    throw new DomainError("TOKEN_EXPIRED", "Pickup token expired");
  }

  const token = signPickupToken(
    order.id,
    order.pickupToken.nonce,
    order.pickupToken.expiresAt,
    input.secret,
  );
  return {
    token,
    expiresAt: order.pickupToken.expiresAt.toISOString(),
  };
}

export async function consumePickupTokenInTx(
  tx: Prisma.TransactionClient,
  input: {
    token: string;
    secret: string;
    now: Date;
  },
): Promise<{ orderId: string; status: OrderStatus }> {
  const parsed = parseAndVerifySignedToken(
    input.token,
    input.secret,
    input.now,
  );

  const tokenRows = await tx.$queryRaw<
    Array<{ nonce: string; usedAt: Date | null }>
  >`
    SELECT "nonce", "usedAt"
    FROM "PickupToken"
    WHERE "orderId" = ${parsed.orderId}
    FOR UPDATE
  `;
  const existingToken = tokenRows[0];
  if (
    existingToken &&
    existingToken.nonce === parsed.nonce &&
    existingToken.usedAt !== null
  ) {
    throw new DomainError("TOKEN_USED", "Pickup token already used");
  }

  const orderRows = await tx.$queryRaw<
    Array<{ id: string; status: OrderStatus }>
  >`
    SELECT "id", "status"
    FROM "Order"
    WHERE "id" = ${parsed.orderId}
    FOR UPDATE
  `;
  const order = orderRows[0];
  if (!order) {
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }
  if (order.status !== "READY") {
    throw new DomainError(
      "ORDER_NOT_READY",
      `Order "${order.id}" is not ready for pickup`,
    );
  }

  const updatedCount = await tx.$executeRaw`
    UPDATE "PickupToken"
    SET "usedAt" = ${input.now}
    WHERE "orderId" = ${parsed.orderId}
      AND "usedAt" IS NULL
      AND "nonce" = ${parsed.nonce}
  `;

  if (updatedCount === 0) {
    const row = await tx.pickupToken.findUnique({
      where: { orderId: parsed.orderId },
      select: { usedAt: true },
    });
    if (row?.usedAt !== null && row?.usedAt !== undefined) {
      throw new DomainError("TOKEN_USED", "Pickup token already used");
    }
    throw new DomainError("TOKEN_INVALID", "Invalid pickup token");
  }

  return { orderId: order.id, status: order.status };
}
