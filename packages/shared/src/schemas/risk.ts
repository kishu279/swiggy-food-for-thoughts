import { z } from "zod";

export const RedirectSuggestionSchema = z.object({
  message: z
    .string()
    .min(1)
    .max(160)
    .refine(
      (v) => !/https?:\/\/|www\./i.test(v),
      "Message must not contain URLs",
    ),
  tone: z.enum(["neutral", "urgent"]),
});

export const RiskActionTypeSchema = z.enum([
  "EXTEND_HOLD",
  "MOVE_TO_NEAREST_HUB",
  "NOTIFY_GROUP_MEMBER",
  "NO_ACTION",
]);

export const RiskEventDtoSchema = z.object({
  id: z.string().min(1),
  orderId: z.string().min(1),
  score: z.number().min(0).max(1),
  factors: z.record(z.string(), z.number()),
  action: z.string().min(1),
  at: z.string().datetime(),
});

export const RedirectDtoSchema = z.object({
  id: z.string().min(1),
  orderId: z.string().min(1),
  fromHubId: z.string().min(1),
  fromSlotId: z.string().min(1),
  toHubId: z.string().min(1),
  toSlotId: z.string().min(1),
  action: z.string().min(1),
  at: z.string().datetime(),
});

export type RedirectSuggestion = z.infer<typeof RedirectSuggestionSchema>;
export type RiskActionType = z.infer<typeof RiskActionTypeSchema>;
export type RiskEventDto = z.infer<typeof RiskEventDtoSchema>;
export type RedirectDto = z.infer<typeof RedirectDtoSchema>;
