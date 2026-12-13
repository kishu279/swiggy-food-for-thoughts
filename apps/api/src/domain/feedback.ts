import {
  DomainError,
  type FeedbackDto,
  type FeedbackTag,
} from "@campus-drop/shared";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { Clock } from "../clock.js";
import { type IdGen, uuidIdGen } from "../id-gen.js";

function isUniqueOrderFeedbackError(err: unknown): boolean {
  if (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    err.code === "P2002"
  ) {
    return true;
  }
  if (typeof err === "object" && err !== null) {
    const record = err as { code?: unknown; cause?: unknown };
    if (record.code === "P2002" || record.code === "23505") {
      return true;
    }
    if (typeof record.cause === "object" && record.cause !== null) {
      const cause = record.cause as { code?: unknown };
      if (cause.code === "23505") {
        return true;
      }
    }
  }
  return false;
}

export async function submitFeedback(
  deps: { prisma: PrismaClient; clock: Clock; idGen?: IdGen },
  input: {
    studentId: string;
    orderId: string;
    rating: number;
    tag?: FeedbackTag | undefined;
    note?: string | undefined;
  },
): Promise<FeedbackDto> {
  const order = await deps.prisma.order.findUnique({
    where: { id: input.orderId },
    select: { id: true, studentId: true, status: true },
  });

  if (!order || order.studentId !== input.studentId) {
    throw new DomainError(
      "ORDER_NOT_FOUND",
      `Order "${input.orderId}" not found`,
    );
  }

  if (order.status !== "PICKED_UP") {
    throw new DomainError(
      "FEEDBACK_NOT_ALLOWED",
      `Feedback is only allowed after pickup (order is "${order.status}")`,
    );
  }

  const now = deps.clock.now();
  const idGen = deps.idGen ?? uuidIdGen;
  try {
    const created = await deps.prisma.feedback.create({
      data: {
        id: `fb-${idGen.next()}`,
        orderId: order.id,
        rating: input.rating,
        tag: input.tag ?? null,
        note: input.note ?? null,
        at: now,
      },
    });
    return {
      id: created.id,
      orderId: created.orderId,
      rating: created.rating,
      tag: (created.tag as FeedbackTag | null) ?? null,
      note: created.note,
      at: created.at.toISOString(),
    };
  } catch (err) {
    if (isUniqueOrderFeedbackError(err)) {
      throw new DomainError(
        "FEEDBACK_EXISTS",
        `Feedback already submitted for order "${order.id}"`,
      );
    }
    throw err;
  }
}
