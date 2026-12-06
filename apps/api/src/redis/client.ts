import { CAPACITY_STATUSES, DomainError } from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";

export interface CampusRedis extends Redis {
  decrFloorZero(key: string): Promise<number>;
}

const DECR_FLOOR_ZERO_LUA = `
local cur = tonumber(redis.call('GET', KEYS[1]) or '0')
if cur > 0 then
  return redis.call('DECR', KEYS[1])
end
redis.call('SET', KEYS[1], 0)
return 0
`;

export function createRedisClient(redisUrl: string): CampusRedis {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: true,
  }) as CampusRedis;

  client.defineCommand("decrFloorZero", {
    numberOfKeys: 1,
    lua: DECR_FLOOR_ZERO_LUA,
  });

  client.on("error", () => {
    // Prevent unhandled error event crashes; operations fail closed with REDIS_UNAVAILABLE
  });

  return client;
}

export function slotBookedKey(slotId: string): string {
  return `slot:${slotId}:booked`;
}

function asRedisError(err: unknown): DomainError {
  if (err instanceof DomainError) return err;
  return new DomainError("REDIS_UNAVAILABLE", "Redis is unavailable");
}

export async function ensureSlotCounter(
  redis: CampusRedis,
  prisma: PrismaClient,
  slotId: string,
): Promise<void> {
  const key = slotBookedKey(slotId);
  let exists: number;
  try {
    exists = await redis.exists(key);
  } catch (err) {
    throw asRedisError(err);
  }

  if (exists === 0) {
    const dbCount = await prisma.order.count({
      where: {
        slotId,
        status: { in: [...CAPACITY_STATUSES] },
      },
    });
    try {
      await redis.set(key, String(dbCount), "NX");
    } catch (err) {
      throw asRedisError(err);
    }
  }
}

export async function decrSlotCounter(
  redis: CampusRedis,
  slotId: string,
): Promise<number> {
  try {
    return await redis.decrFloorZero(slotBookedKey(slotId));
  } catch (err) {
    throw asRedisError(err);
  }
}

export async function bookSlotCapacity(
  redis: CampusRedis,
  prisma: PrismaClient,
  slotId: string,
  capacity: number,
): Promise<number> {
  await ensureSlotCounter(redis, prisma, slotId);

  let booked: number;
  try {
    booked = await redis.incr(slotBookedKey(slotId));
  } catch (err) {
    throw asRedisError(err);
  }

  if (booked > capacity) {
    await decrSlotCounter(redis, slotId);
    throw new DomainError("SLOT_FULL", `Slot "${slotId}" is full`);
  }

  return booked;
}
