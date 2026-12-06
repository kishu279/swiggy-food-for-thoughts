import { z } from "zod";

export const GroupStatusSchema = z.enum([
  "OPEN",
  "ASSIGNED",
  "AT_HUB",
  "COMPLETED",
]);

export const GroupDtoSchema = z.object({
  id: z.string().min(1),
  hubId: z.string().min(1),
  slotId: z.string().min(1),
  status: GroupStatusSchema,
  memberCount: z.number().int().nonnegative(),
});

export type GroupStatus = z.infer<typeof GroupStatusSchema>;
export type GroupDto = z.infer<typeof GroupDtoSchema>;
