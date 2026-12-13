export interface SimIsolationInput {
  databaseUrl: string;
  redisUrl: string;
  forbiddenRedisIndexes: readonly number[];
}

export function extractPostgresDbName(databaseUrl: string): string {
  const parsed = new URL(databaseUrl);
  return parsed.pathname.replace(/^\//, "");
}

export function extractRedisDbIndex(redisUrl: string): number {
  const parsed = new URL(redisUrl);
  const raw = parsed.pathname.replace(/^\//, "");
  const index = raw === "" ? 0 : Number(raw);
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Invalid Redis logical DB index in "${redisUrl}"`);
  }
  return index;
}

export function assertSimIsolation(input: SimIsolationInput): {
  dbName: string;
  redisDbIndex: number;
} {
  const dbName = extractPostgresDbName(input.databaseUrl);
  if (!dbName.endsWith("_sim")) {
    throw new Error(
      `Refusing simulation on database "${dbName}": SIM_DATABASE_URL database name must end with "_sim"`,
    );
  }
  const redisDbIndex = extractRedisDbIndex(input.redisUrl);
  if (input.forbiddenRedisIndexes.includes(redisDbIndex)) {
    throw new Error(
      `Refusing simulation on Redis DB index ${redisDbIndex}: conflicts with dev/test/e2e index (${input.forbiddenRedisIndexes.join(", ")})`,
    );
  }
  return { dbName, redisDbIndex };
}
