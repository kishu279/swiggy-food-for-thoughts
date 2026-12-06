import { describe, expect, it } from "vitest";
import { ORDER_STATUSES } from "../src/index.js";

describe("shared smoke", () => {
  it("loads shared module", () => {
    expect(ORDER_STATUSES.length).toBeGreaterThan(0);
  });
});
