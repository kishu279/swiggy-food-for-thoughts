import {
  FEEDBACK_TAGS,
  METRIC_TYPES,
  MetricEventTypeSchema,
  MetricsSummarySchema,
  type FeedbackSummary,
  type MetricCounts,
  type MetricEventType,
  type MetricsSummary,
  type MetricsSummaryQuery,
} from "@campus-drop/shared";
import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { type IdGen, uuidIdGen } from "../id-gen.js";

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
  idGen: IdGen = uuidIdGen,
): Promise<void> {
  const parsed = RecordMetricInputSchema.parse(input);
  const id = `me-${idGen.next()}`;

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

function emptyCounts(): MetricCounts {
  const counts = {} as Record<MetricEventType, number>;
  for (const metricType of METRIC_TYPES) {
    counts[metricType] = 0;
  }
  return counts as MetricCounts;
}

function emptyByTag(): FeedbackSummary["byTag"] {
  const byTag = {} as Record<(typeof FEEDBACK_TAGS)[number], number>;
  for (const tag of FEEDBACK_TAGS) {
    byTag[tag] = 0;
  }
  return byTag as FeedbackSummary["byTag"];
}

export async function getMetricsSummary(
  prisma: PrismaClient,
  query: MetricsSummaryQuery,
): Promise<MetricsSummary> {
  const atFilter: Prisma.DateTimeFilter = {};
  if (query.from !== undefined) {
    atFilter.gte = new Date(query.from);
  }
  if (query.to !== undefined) {
    atFilter.lte = new Date(query.to);
  }
  const hasRange = query.from !== undefined || query.to !== undefined;
  const where = hasRange ? { at: atFilter } : {};

  const [groupedMetrics, feedbackAgg, feedbackTags, feedbackRatings] =
    await Promise.all([
      prisma.metricEvent.groupBy({
        by: ["type"],
        where,
        _count: { _all: true },
        _avg: { valueNum: true },
      }),
      prisma.feedback.aggregate({
        where,
        _count: { _all: true },
        _avg: { rating: true },
      }),
      prisma.feedback.groupBy({
        by: ["tag"],
        where: { ...where, tag: { not: null } },
        _count: { _all: true },
      }),
      prisma.feedback.groupBy({
        by: ["rating"],
        where,
        _count: { _all: true },
      }),
    ]);

  const counts = emptyCounts();
  let avgRiderWaitSeconds: number | null = null;

  for (const row of groupedMetrics) {
    const parsedType = MetricEventTypeSchema.safeParse(row.type);
    if (!parsedType.success) {
      continue;
    }
    counts[parsedType.data] = row._count._all;
    if (
      parsedType.data === "rider_wait_seconds" &&
      row._count._all > 0 &&
      row._avg.valueNum !== null
    ) {
      avgRiderWaitSeconds = row._avg.valueNum;
    }
  }

  const pickupDenominator = counts.pickup_success + counts.failed_pickup;
  const pickupSuccessRate =
    pickupDenominator > 0 ? counts.pickup_success / pickupDenominator : null;

  const byTag = emptyByTag();
  for (const row of feedbackTags) {
    if (row.tag && row.tag in byTag) {
      byTag[row.tag as keyof typeof byTag] = row._count._all;
    }
  }

  const byRating: FeedbackSummary["byRating"] = {
    "1": 0,
    "2": 0,
    "3": 0,
    "4": 0,
    "5": 0,
  };
  for (const row of feedbackRatings) {
    const key = String(row.rating);
    if (
      key === "1" ||
      key === "2" ||
      key === "3" ||
      key === "4" ||
      key === "5"
    ) {
      byRating[key] = row._count._all;
    }
  }

  return MetricsSummarySchema.parse({
    counts,
    pickupSuccessRate,
    redirectSaved: counts.redirect_saved,
    avgRiderWaitSeconds,
    doorEquivalentStops: counts.door_equivalent_stop,
    feedback: {
      count: feedbackAgg._count._all,
      average:
        feedbackAgg._count._all > 0 && feedbackAgg._avg.rating !== null
          ? feedbackAgg._avg.rating
          : null,
      byTag,
      byRating,
    },
  });
}
