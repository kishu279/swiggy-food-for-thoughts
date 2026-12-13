import { createHash } from "node:crypto";

export interface SeededRng {
  next(): number;
  uniform(min: number, max: number): number;
  int(min: number, maxInclusive: number): number;
  gaussian(mean: number, sd: number): number;
}

function hashSeed(seed: number, streamName: string): number {
  const digest = createHash("sha256")
    .update(`${seed}:${streamName}`, "utf8")
    .digest();
  return digest.readUInt32BE(0) >>> 0;
}

function mulberry32(initialState: number): () => number {
  let state = initialState >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRngStream(seed: number, streamName: string): SeededRng {
  const nextRaw = mulberry32(hashSeed(seed, streamName));

  const next = (): number => nextRaw();

  const uniform = (min: number, max: number): number =>
    min + next() * (max - min);

  const int = (min: number, maxInclusive: number): number =>
    min + Math.floor(next() * (maxInclusive - min + 1));

  const gaussian = (mean: number, sd: number): number => {
    // Box-Muller transform; clamp u1 away from 0 to avoid log(0)
    const u1 = Math.max(1e-12, next());
    const u2 = next();
    const z0 = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return mean + z0 * sd;
  };

  return { next, uniform, int, gaussian };
}
