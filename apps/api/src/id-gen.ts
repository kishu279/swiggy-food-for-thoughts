import { randomUUID } from "node:crypto";

export interface IdGen {
  next(): string;
}

export const uuidIdGen: IdGen = {
  next: () => randomUUID(),
};

export function createSeededIdGen(seed: string | number): IdGen {
  let counter = 0;
  const tag = String(seed);
  return {
    next: () => {
      counter += 1;
      return `sim-${tag}-${String(counter).padStart(8, "0")}`;
    },
  };
}
