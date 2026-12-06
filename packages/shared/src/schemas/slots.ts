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
  booked: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
});

export const GetSlotsQuerySchema = z.object({
  hubId: z.string().min(1),
});

export const AssignSlotInputSchema = z.object({
  riderId: z.string().min(1),
});

export const AssignSlotResultSchema = z.object({
  slotId: z.string().min(1),
  assignedCount: z.number().int().nonnegative(),
});

export type HubDto = z.infer<typeof HubDtoSchema>;
export type SlotDto = z.infer<typeof SlotDtoSchema>;
export type GetSlotsQuery = z.infer<typeof GetSlotsQuerySchema>;
export type AssignSlotInput = z.infer<typeof AssignSlotInputSchema>;
export type AssignSlotResult = z.infer<typeof AssignSlotResultSchema>;
