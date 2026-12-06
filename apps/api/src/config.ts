import { z } from "zod";

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
});

const parsed = EnvSchema.parse(process.env);

export const config = Object.freeze({
  DATABASE_URL: parsed.DATABASE_URL,
});
