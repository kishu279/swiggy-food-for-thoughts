import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

describe("api smoke", () => {
  it("exports createApp", () => {
    expect(typeof createApp).toBe("function");
  });
});
