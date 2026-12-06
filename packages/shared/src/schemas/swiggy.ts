import { z } from "zod";

export const RestaurantSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  prepMinutes: z.number().int().positive(),
});

export const PlaceOrderInputSchema = z.object({
  studentId: z.string().min(1),
  restaurantId: z.string().min(1),
  hubId: z.string().min(1),
  slotId: z.string().min(1),
});

export const PlaceOrderResultSchema = z.object({
  swiggyOrderRef: z.string().min(1),
});

export const BatchPickupInputSchema = z.object({
  hubId: z.string().min(1),
  slotId: z.string().min(1),
  orderRefs: z.array(z.string().min(1)).min(1),
});

export const BatchPickupResultSchema = z.object({
  riderId: z.string().min(1),
  etaMinutes: z.number().int().nonnegative(),
});

export const RewardInputSchema = z.object({
  studentId: z.string().min(1),
  orderId: z.string().min(1),
  groupSize: z.number().int().positive(),
});

export const RewardResultSchema = z.object({
  granted: z.boolean(),
  points: z.number().int().nonnegative(),
});

export type Restaurant = z.infer<typeof RestaurantSchema>;
export type PlaceOrderInput = z.infer<typeof PlaceOrderInputSchema>;
export type PlaceOrderResult = z.infer<typeof PlaceOrderResultSchema>;
export type BatchPickupInput = z.infer<typeof BatchPickupInputSchema>;
export type BatchPickupResult = z.infer<typeof BatchPickupResultSchema>;
export type RewardInput = z.infer<typeof RewardInputSchema>;
export type RewardResult = z.infer<typeof RewardResultSchema>;
