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
