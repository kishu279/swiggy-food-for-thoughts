import { z } from "zod";

export const CreateFeedbackSchema = z.object({
  orderId: z.string().min(1),
  rating: z.number().int().min(1).max(5),
  tag: z.string().max(64).optional(),
  note: z.string().max(500).optional(),
});

export const MetricEventTypeSchema = z.enum([
  "order_created",
  "slot_booked",
  "pickup_success",
  "failed_pickup",
  "redirect_saved",
  "rider_wait_seconds",
  "door_equivalent_stop",
]);

export const MetricsSummarySchema = z.object({
  ordersCreated: z.number().int().nonnegative(),
  slotsBooked: z.number().int().nonnegative(),
  pickupSuccess: z.number().int().nonnegative(),
  failedPickup: z.number().int().nonnegative(),
  redirectSaved: z.number().int().nonnegative(),
  doorEquivalentStops: z.number().int().nonnegative(),
  avgRiderWaitSeconds: z.number().nonnegative(),
});

export type CreateFeedbackInput = z.infer<typeof CreateFeedbackSchema>;
export type MetricEventType = z.infer<typeof MetricEventTypeSchema>;
export type MetricsSummary = z.infer<typeof MetricsSummarySchema>;
