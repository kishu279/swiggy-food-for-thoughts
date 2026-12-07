import { z } from "zod";

export const METRIC_TYPES = [
  "order_created",
  "slot_booked",
  "pickup_success",
  "failed_pickup",
  "redirect_saved",
  "rider_wait_seconds",
  "door_equivalent_stop",
  "order_cancelled",
  "counter_compensation_failed",
  "counter_release_failed",
] as const;

export const MetricEventTypeSchema = z.enum(METRIC_TYPES);

export const FEEDBACK_TAGS = [
  "ON_TIME",
  "LATE",
  "WRONG_ITEMS",
  "HUB_CROWDED",
  "QR_PROBLEM",
  "OTHER",
] as const;

export const FeedbackTagSchema = z.enum(FEEDBACK_TAGS);

export const CreateFeedbackSchema = z.object({
  orderId: z.string().min(1),
  rating: z.number().int().min(1).max(5),
  tag: FeedbackTagSchema.optional(),
  note: z.string().max(280).optional(),
});

export const FeedbackDtoSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  rating: z.number().int().min(1).max(5),
  tag: FeedbackTagSchema.nullable(),
  note: z.string().nullable(),
  at: z.string().datetime(),
});

export const MetricsSummaryQuerySchema = z
  .object({
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
  })
  .refine(
    (q) => {
      if (q.from !== undefined && q.to !== undefined) {
        return new Date(q.from).getTime() < new Date(q.to).getTime();
      }
      return true;
    },
    { message: "from must be before to", path: ["from"] },
  );

const nonnegInt = z.number().int().nonnegative();

export const MetricCountsSchema = z.object({
  order_created: nonnegInt,
  slot_booked: nonnegInt,
  pickup_success: nonnegInt,
  failed_pickup: nonnegInt,
  redirect_saved: nonnegInt,
  rider_wait_seconds: nonnegInt,
  door_equivalent_stop: nonnegInt,
  order_cancelled: nonnegInt,
  counter_compensation_failed: nonnegInt,
  counter_release_failed: nonnegInt,
});

export const FeedbackSummarySchema = z.object({
  count: nonnegInt,
  average: z.number().nullable(),
  byTag: z.object({
    ON_TIME: nonnegInt,
    LATE: nonnegInt,
    WRONG_ITEMS: nonnegInt,
    HUB_CROWDED: nonnegInt,
    QR_PROBLEM: nonnegInt,
    OTHER: nonnegInt,
  }),
  byRating: z.object({
    "1": nonnegInt,
    "2": nonnegInt,
    "3": nonnegInt,
    "4": nonnegInt,
    "5": nonnegInt,
  }),
});

export const MetricsSummarySchema = z.object({
  counts: MetricCountsSchema,
  pickupSuccessRate: z.number().nullable(),
  redirectSaved: nonnegInt,
  avgRiderWaitSeconds: z.number().nullable(),
  doorEquivalentStops: nonnegInt,
  feedback: FeedbackSummarySchema,
});

export type FeedbackTag = z.infer<typeof FeedbackTagSchema>;
export type CreateFeedbackInput = z.infer<typeof CreateFeedbackSchema>;
export type FeedbackDto = z.infer<typeof FeedbackDtoSchema>;
export type MetricEventType = z.infer<typeof MetricEventTypeSchema>;
export type MetricsSummaryQuery = z.infer<typeof MetricsSummaryQuerySchema>;
export type MetricCounts = z.infer<typeof MetricCountsSchema>;
export type FeedbackSummary = z.infer<typeof FeedbackSummarySchema>;
export type MetricsSummary = z.infer<typeof MetricsSummarySchema>;
