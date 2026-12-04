import { describe, expect, it } from "vitest";
import { SHARED_READY } from "../src/index.js";

describe("shared smoke", () => {
  it("loads shared module", () => {
    expect(SHARED_READY).toBe(true);
  });
});
