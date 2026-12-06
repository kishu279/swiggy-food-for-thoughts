import { describe, expect, it } from "vitest";
import {
  DomainError,
  ORDER_EVENTS,
  ORDER_STATUSES,
  TERMINAL_STATUSES,
  TRANSITIONS,
  transition,
  type OrderEvent,
  type OrderStatus,
} from "../src/index.js";

const EXPECTED_LEGAL: ReadonlyArray<
  readonly [OrderStatus, OrderEvent, OrderStatus]
> = [
  ["CREATED", "confirm", "CONFIRMED"],
  ["CREATED", "cancel", "CANCELLED"],
  ["CONFIRMED", "assign", "ASSIGNED"],
  ["CONFIRMED", "cancel", "CANCELLED"],
  ["ASSIGNED", "arrive_hub", "AT_HUB"],
  ["ASSIGNED", "cancel", "CANCELLED"],
  ["AT_HUB", "mark_ready", "READY"],
  ["READY", "pickup", "PICKED_UP"],
  ["READY", "redirect", "REDIRECTED"],
  ["READY", "flag_failed", "FAILED_PICKUP"],
  ["FAILED_PICKUP", "redirect", "REDIRECTED"],
  ["REDIRECTED", "arrive_hub", "AT_HUB"],
];

describe("Order state machine", () => {
  it("U-SM-01 every legal transition returns the expected status and invokes onTransition", () => {
    const now = new Date("2026-12-06T12:00:00.000Z");
    let count = 0;

    for (const [from, event, expected] of EXPECTED_LEGAL) {
      let recorded: OrderStatus | undefined;
      const next = transition({ id: "ord-1", status: from }, event, {
        now,
        onTransition: (rec) => {
          recorded = rec.to;
          expect(rec.from).toBe(from);
          expect(rec.event).toBe(event);
          expect(rec.at).toBe(now);
        },
      });
      expect(next).toBe(expected);
      expect(recorded).toBe(expected);
      count += 1;
    }

    expect(count).toBe(EXPECTED_LEGAL.length);
  });

  it("U-SM-02 every illegal (from, event) pair throws ILLEGAL_TRANSITION", () => {
    const legalKeys = new Set(EXPECTED_LEGAL.map(([f, e]) => `${f}:${e}`));
    let totalPairs = 0;
    let illegalCount = 0;

    for (const status of ORDER_STATUSES) {
      for (const event of ORDER_EVENTS) {
        totalPairs += 1;
        if (legalKeys.has(`${status}:${event}`)) {
          expect(TRANSITIONS[status][event]).toBeDefined();
          continue;
        }
        expect(TRANSITIONS[status][event]).toBeUndefined();
        expect(() => transition({ id: "ord-1", status }, event)).toThrowError(
          DomainError,
        );
        try {
          transition({ id: "ord-1", status }, event);
        } catch (err) {
          expect(err).toBeInstanceOf(DomainError);
          expect((err as DomainError).code).toBe("ILLEGAL_TRANSITION");
        }
        illegalCount += 1;
      }
    }

    console.info(
      `U-SM-02 checked ${totalPairs} (state, event) pairs: ${EXPECTED_LEGAL.length} legal, ${illegalCount} illegal`,
    );
    expect(totalPairs).toBe(ORDER_STATUSES.length * ORDER_EVENTS.length);
    expect(illegalCount).toBe(totalPairs - EXPECTED_LEGAL.length);
  });

  it("U-SM-03 terminal states accept no events; FAILED_PICKUP accepts only redirect; REDIRECTED accepts arrive_hub", () => {
    for (const terminal of TERMINAL_STATUSES) {
      for (const event of ORDER_EVENTS) {
        expect(() =>
          transition({ id: "ord-1", status: terminal }, event),
        ).toThrowError(DomainError);
      }
    }

    expect(
      transition({ id: "ord-1", status: "FAILED_PICKUP" }, "redirect"),
    ).toBe("REDIRECTED");
    for (const event of ORDER_EVENTS) {
      if (event !== "redirect") {
        expect(() =>
          transition({ id: "ord-1", status: "FAILED_PICKUP" }, event),
        ).toThrowError(DomainError);
      }
    }

    expect(
      transition({ id: "ord-1", status: "REDIRECTED" }, "arrive_hub"),
    ).toBe("AT_HUB");
    for (const event of ORDER_EVENTS) {
      if (event !== "arrive_hub") {
        expect(() =>
          transition({ id: "ord-1", status: "REDIRECTED" }, event),
        ).toThrowError(DomainError);
      }
    }
  });
});
