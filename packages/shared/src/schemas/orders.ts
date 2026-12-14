import { z } from "zod";
import { ORDER_EVENTS, ORDER_STATUSES } from "../state-machine.js";
import { OrderItemInputSchema, OrderItemSnapshotSchema } from "./swiggy.js";

export const PickupModeSchema = z.enum(["HUB", "DOOR"]);
export const OrderStatusSchema = z.enum(ORDER_STATUSES);
export const OrderEventSchema = z.enum(ORDER_EVENTS);

export const CreateOrderInputSchema = z
  .object({
    hubId: z.string().min(1),
    slotId: z.string().min(1),
    pickupMode: PickupModeSchema.default("HUB"),
    restaurantId: z.string().min(1).optional(),
    items: z.array(OrderItemInputSchema).optional(),
  })
  .strict();

export const OrderRedirectInfoSchema = z.object({
  fromHubName: z.string().min(1),
  fromSlotStartsAt: z.string().datetime(),
  toHubName: z.string().min(1),
  toSlotStartsAt: z.string().datetime(),
  at: z.string().datetime(),
});

export const OrderDtoSchema = z.object({
  id: z.string().min(1),
  studentId: z.string().min(1),
  hubId: z.string().min(1),
  hubName: z.string().min(1),
  slotId: z.string().min(1),
  slotStartsAt: z.string().datetime(),
  slotEndsAt: z.string().datetime(),
  groupId: z.string().nullable(),
  pickupMode: PickupModeSchema,
  status: OrderStatusSchema,
  swiggyOrderRef: z.string().min(1),
  restaurantId: z.string().nullable(),
  restaurantName: z.string().nullable(),
  items: z.array(OrderItemSnapshotSchema),
  totalMinor: z.number().int().nonnegative().nullable(),
  redirect: OrderRedirectInfoSchema.nullable(),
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
    staffCode: z.string().min(1).optional(),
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

export const ScanTokenInputSchema = z.object({
  token: z.string(),
});

export const PickupQrDtoSchema = z.object({
  token: z.string().min(1),
  expiresAt: z.string().datetime(),
});

export type DemoRole = z.infer<typeof DemoRoleSchema>;
export type DemoAuthInput = z.infer<typeof DemoAuthInputSchema>;
export type PickupMode = z.infer<typeof PickupModeSchema>;
export type CreateOrderInput = z.infer<typeof CreateOrderInputSchema>;
export type OrderRedirectInfo = z.infer<typeof OrderRedirectInfoSchema>;
export type OrderDto = z.infer<typeof OrderDtoSchema>;
export type ErrorBody = z.infer<typeof ErrorBodySchema>;
export type ScanTokenInput = z.infer<typeof ScanTokenInputSchema>;
export type PickupQrDto = z.infer<typeof PickupQrDtoSchema>;
