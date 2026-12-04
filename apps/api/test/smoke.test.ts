import { describe, expect, it } from "vitest";
import { API_READY } from "../src/index.js";

describe("api smoke", () => {
  it("loads api module", () => {
    expect(API_READY).toBe(true);
  });
});
