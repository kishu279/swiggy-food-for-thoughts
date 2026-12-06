import { describe, expect, it } from "vitest";
import { deriveGroupStatus } from "../src/index.js";

describe("deriveGroupStatus", () => {
  it("U-GR-01 covers all group status derivation branches", () => {
    expect(deriveGroupStatus([])).toBe("FORMING");
    expect(deriveGroupStatus(["CREATED", "CONFIRMED"])).toBe("FORMING");
    expect(deriveGroupStatus(["CONFIRMED", "CANCELLED"])).toBe("FORMING");

    expect(deriveGroupStatus(["CONFIRMED", "ASSIGNED"])).toBe("ASSIGNED");
    expect(deriveGroupStatus(["CONFIRMED", "REDIRECTED"])).toBe("ASSIGNED");
    expect(deriveGroupStatus(["ASSIGNED", "PICKED_UP"])).toBe("ASSIGNED");

    expect(deriveGroupStatus(["ASSIGNED", "AT_HUB"])).toBe("AT_HUB");
    expect(deriveGroupStatus(["CONFIRMED", "READY"])).toBe("AT_HUB");

    expect(deriveGroupStatus(["PICKED_UP"])).toBe("CLOSED");
    expect(deriveGroupStatus(["PICKED_UP", "CANCELLED", "FAILED_PICKUP"])).toBe(
      "CLOSED",
    );
  });
});
