import { z } from "zod";

export const HubDtoSchema = z.object({
  id: z.string().min(1),
  campusId: z.string().min(1),
  name: z.string().min(1),
  lat: z.number(),
  lng: z.number(),
  capacityPerSlot: z.number().int().positive(),
});

export const SlotDtoSchema = z.object({
  id: z.string().min(1),
  hubId: z.string().min(1),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  capacity: z.number().int().positive(),
  remaining: z.number().int().nonnegative(),
});

export const GetSlotsQuerySchema = z.object({
  hubId: z.string().min(1),
});

export type HubDto = z.infer<typeof HubDtoSchema>;
export type SlotDto = z.infer<typeof SlotDtoSchema>;
export type GetSlotsQuery = z.infer<typeof GetSlotsQuerySchema>;
