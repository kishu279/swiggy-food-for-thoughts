import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { config } from "../config.js";

export function createPrismaClient(
  connectionString: string,
  maxPoolSize: number = config.DB_POOL_MAX,
): PrismaClient {
  const adapter = new PrismaPg({ connectionString, max: maxPoolSize });
  return new PrismaClient({ adapter });
}

export const prisma = createPrismaClient(
  config.DATABASE_URL,
  config.DB_POOL_MAX,
);
