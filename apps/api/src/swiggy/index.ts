import { DomainError } from "@campus-drop/shared";
import { MockSwiggyAdapter } from "./mock.js";
import type { SwiggyPort } from "./port.js";

export type { SwiggyPort } from "./port.js";
export {
  MockSwiggyAdapter,
  type SwiggyFailureCode,
  type SwiggyMethod,
} from "./mock.js";

export function createSwiggyAdapter(adapterType: "mock" | "mcp"): SwiggyPort {
  if (adapterType === "mcp") {
    throw new DomainError(
      "NOT_SUPPORTED",
      "Swiggy MCP adapter is not verified or supported",
    );
  }
  return new MockSwiggyAdapter();
}
