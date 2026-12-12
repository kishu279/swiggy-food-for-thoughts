export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export class OffsetClock implements Clock {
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
