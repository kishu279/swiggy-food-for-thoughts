import { randomUUID } from "node:crypto";
import {
  MetricEventTypeSchema,
  type MetricEventType,
} from "@campus-drop/shared";
import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";

export type MetricDb = PrismaClient | Prisma.TransactionClient;

const RecordMetricInputSchema = z.object({
  type: MetricEventTypeSchema,
  orderId: z.string().min(1).optional(),
  valueNum: z.number().finite().optional(),
  dedupeKey: z.string().min(1).max(200).optional(),
  at: z.date(),
});

export interface RecordMetricInput {
  type: MetricEventType;
  orderId?: string;
  valueNum?: number;
  dedupeKey?: string;
  at: Date;
}

/**
 * Single authoritative writer for MetricEvent rows.
 * Uses ON CONFLICT (dedupeKey) DO NOTHING when dedupeKey is provided.
 */
export async function recordMetric(
  db: MetricDb,
  input: RecordMetricInput,
): Promise<void> {
  const parsed = RecordMetricInputSchema.parse(input);
  const id = `me-${randomUUID()}`;

  if (parsed.dedupeKey !== undefined) {
    await db.$executeRaw`
      INSERT INTO "MetricEvent" ("id", "type", "orderId", "valueNum", "dedupeKey", "at")
      VALUES (
        ${id},
        ${parsed.type},
        ${parsed.orderId ?? null},
        ${parsed.valueNum ?? null},
        ${parsed.dedupeKey},
        ${parsed.at}
      )
      ON CONFLICT ("dedupeKey") DO NOTHING
    `;
    return;
  }

  await db.metricEvent.create({
    data: {
      id,
      type: parsed.type,
      orderId: parsed.orderId ?? null,
      valueNum: parsed.valueNum ?? null,
      at: parsed.at,
    },
  });
}
