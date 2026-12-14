import type { ErrorCode } from "@campus-drop/shared";
import { ApiClientError } from "./api.js";

const FRIENDLY_ERROR_MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_ERROR: "Please check the highlighted details and try again.",
  PICKUP_MODE_UNSUPPORTED:
    "Door delivery is unavailable in Campus Drop right now. Pick a campus hub.",
  SLOT_HUB_MISMATCH:
    "That pickup window does not match the hub you chose. Please pick again.",
  UNAUTHENTICATED: "Please sign in to continue.",
  UNAUTHORIZED: "Please sign in to continue.",
  FORBIDDEN: "Your current role cannot open or change this item.",
  HUB_NOT_FOUND: "That pickup hub could not be found. Please choose another.",
  SLOT_NOT_FOUND:
    "That pickup window could not be found. Please choose another.",
  RESTAURANT_NOT_FOUND:
    "That restaurant is currently unavailable. Please choose another.",
  ORDER_NOT_FOUND: "We could not find that order under your account.",
  NOT_FOUND: "We could not find what you were looking for.",
  ILLEGAL_TRANSITION:
    "Your order just updated. Refresh to view its latest stage.",
  INVALID_ITEMS:
    "Please choose at least one valid menu item before placing your order.",
  SLOT_FULL:
    "This pickup window just filled up. Choose another window below — your items are saved.",
  CONFLICT: "That change conflicted with a newer update. Please refresh.",
  TOKEN_USED: "This pickup pass was already scanned.",
  TOKEN_EXPIRED: "This pickup pass has expired. Ask hub staff for next steps.",
  TOKEN_INVALID: "This pickup pass could not be verified.",
  ORDER_NOT_READY:
    "Your order is not ready for pickup yet. Wait until hub staff mark it ready.",
  FEEDBACK_NOT_ALLOWED: "Feedback opens right after you pick up your order.",
  FEEDBACK_EXISTS: "You have already rated this pickup. Thank you!",
  SWIGGY_REJECTED:
    "The restaurant could not accept this order right now. Please try another.",
  SWIGGY_UNAVAILABLE:
    "Order placement is temporarily busy. Please try again in a moment.",
  SWIGGY_TIMEOUT: "Order placement took too long to respond. Please try again.",
  REDIS_UNAVAILABLE:
    "Live slot booking is temporarily unavailable. Please try again shortly.",
  RATE_LIMITED: "You are making requests too quickly. Please wait a moment.",
  NOT_SUPPORTED: "This option is not available in this demo.",
  INTERNAL: "Something went wrong on our side. Please try again shortly.",
};

const GENERIC_ERROR_MESSAGE =
  "Something unexpected happened. Please try again in a moment.";

export function friendlyMessage(code: string): string {
  if (Object.prototype.hasOwnProperty.call(FRIENDLY_ERROR_MESSAGES, code)) {
    return FRIENDLY_ERROR_MESSAGES[code as ErrorCode];
  }
  return GENERIC_ERROR_MESSAGE;
}

export function toFriendlyError(err: unknown): string {
  if (err instanceof ApiClientError) {
    return friendlyMessage(err.code);
  }
  if (err instanceof Error && err.name === "AbortError") {
    return "";
  }
  return GENERIC_ERROR_MESSAGE;
}
