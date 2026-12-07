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

export const MetricsSummarySchema = z.object({
  ordersCreated: z.number().int().nonnegative(),
  slotsBooked: z.number().int().nonnegative(),
  pickupSuccess: z.number().int().nonnegative(),
  failedPickup: z.number().int().nonnegative(),
  redirectSaved: z.number().int().nonnegative(),
  doorEquivalentStops: z.number().int().nonnegative(),
  avgRiderWaitSeconds: z.number().nonnegative(),
});

export type FeedbackTag = z.infer<typeof FeedbackTagSchema>;
export type CreateFeedbackInput = z.infer<typeof CreateFeedbackSchema>;
export type FeedbackDto = z.infer<typeof FeedbackDtoSchema>;
export type MetricEventType = z.infer<typeof MetricEventTypeSchema>;
export type MetricsSummary = z.infer<typeof MetricsSummarySchema>;
