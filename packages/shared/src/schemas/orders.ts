import { z } from "zod";
import { ORDER_EVENTS, ORDER_STATUSES } from "../state-machine.js";

export const PickupModeSchema = z.enum(["HUB", "DOOR"]);
export const OrderStatusSchema = z.enum(ORDER_STATUSES);
export const OrderEventSchema = z.enum(ORDER_EVENTS);

export const CreateOrderInputSchema = z.object({
  hubId: z.string().min(1),
  slotId: z.string().min(1),
  pickupMode: PickupModeSchema.default("HUB"),
  restaurantId: z.string().min(1).default("rest-1"),
});

export const OrderDtoSchema = z.object({
  id: z.string().min(1),
  studentId: z.string().min(1),
  hubId: z.string().min(1),
  slotId: z.string().min(1),
  groupId: z.string().nullable(),
  pickupMode: PickupModeSchema,
  status: OrderStatusSchema,
  swiggyOrderRef: z.string().min(1),
  holdUntil: z.string().datetime(),
  createdAt: z.string().datetime(),
  readyAt: z.string().datetime().nullable(),
  pickedUpAt: z.string().datetime().nullable(),
});

export const ErrorBodySchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
});

export const DemoRoleSchema = z.enum(["student", "rider", "hub"]);

export const DemoAuthInputSchema = z
  .object({
    role: DemoRoleSchema,
    studentId: z.string().min(1).optional(),
    riderId: z.string().min(1).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.role === "rider" && !data.riderId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["riderId"],
        message: "riderId is required when role is rider",
      });
    }
  });

export type DemoRole = z.infer<typeof DemoRoleSchema>;
export type DemoAuthInput = z.infer<typeof DemoAuthInputSchema>;
export type PickupMode = z.infer<typeof PickupModeSchema>;
export type CreateOrderInput = z.infer<typeof CreateOrderInputSchema>;
export type OrderDto = z.infer<typeof OrderDtoSchema>;
export type ErrorBody = z.infer<typeof ErrorBodySchema>;
