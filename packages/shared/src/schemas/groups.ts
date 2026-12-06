import { z } from "zod";

export const GroupStatusSchema = z.enum([
  "FORMING",
  "ASSIGNED",
  "AT_HUB",
  "CLOSED",
]);

export const JoinGroupInputSchema = z.object({
  orderId: z.string().min(1),
});

export const GroupDtoSchema = z.object({
  id: z.string().min(1),
  hubId: z.string().min(1),
  slotId: z.string().min(1),
  status: GroupStatusSchema,
  memberCount: z.number().int().nonnegative(),
  optedInCount: z.number().int().nonnegative().optional(),
});

export type JoinGroupInput = z.infer<typeof JoinGroupInputSchema>;
export type GroupDto = z.infer<typeof GroupDtoSchema>;
