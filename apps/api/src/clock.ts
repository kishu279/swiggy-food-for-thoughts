import type { CampusRedis } from "./redis/client.js";

export interface Clock {
  now(): Date;
  sync?(): Promise<void>;
}

export interface AdvanceableClock extends Clock {
  advanceMinutes(minutes: number): Promise<Date> | Date;
}

export const DEMO_CLOCK_OFFSET_KEY = "demo:clock:offsetMs";

export const systemClock: Clock = {
  now: () => new Date(),
};

export class OffsetClock implements AdvanceableClock {
  private offsetMs = 0;

  constructor(private readonly inner: Clock) {}

  now(): Date {
    return new Date(this.inner.now().getTime() + this.offsetMs);
  }

  advanceMinutes(minutes: number): Date {
    this.offsetMs += minutes * 60_000;
    return this.now();
  }
}

export class RedisOffsetClock implements AdvanceableClock {
  private cachedOffsetMs = 0;

  constructor(
    private readonly inner: Clock,
    private readonly redis: CampusRedis,
  ) {}

  async sync(): Promise<void> {
    try {
      const raw = await this.redis.get(DEMO_CLOCK_OFFSET_KEY);
      if (raw === null) {
        this.cachedOffsetMs = 0;
        return;
      }
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        this.cachedOffsetMs = parsed;
      }
    } catch {
      // Fail open on transient Redis sync read so request latency isn't broken by stale offset read
    }
  }

  now(): Date {
    return new Date(this.inner.now().getTime() + this.cachedOffsetMs);
  }

  async advanceMinutes(minutes: number): Promise<Date> {
    const deltaMs = Math.round(minutes * 60_000);
    const nextOffset = await this.redis.incrby(DEMO_CLOCK_OFFSET_KEY, deltaMs);
    this.cachedOffsetMs = nextOffset;
    return this.now();
  }
}

export function isAdvanceableClock(clock: Clock): clock is AdvanceableClock {
  return (
    typeof (clock as Partial<AdvanceableClock>).advanceMinutes === "function"
  );
}

export class SimClock implements Clock {
  private currentMs: number;

  constructor(initial: Date) {
    this.currentMs = initial.getTime();
  }

  now(): Date {
    return new Date(this.currentMs);
  }

  set(t: Date): void {
    this.currentMs = t.getTime();
  }
}
