import { describe, expect, it } from "vitest";
import { WEB_READY } from "../src/index.js";

describe("web smoke", () => {
  it("loads web module", () => {
    expect(WEB_READY).toBe(true);
  });
});
