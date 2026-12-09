import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ERROR_CODES, ORDER_STATUSES } from "@campus-drop/shared";
import { describe, expect, it } from "vitest";
import { ORDER_STATUS_META } from "../src/design/status.js";
import { friendlyMessage } from "../src/lib/errors.js";
import {
  formatCountdown,
  formatMoney,
  formatPickupWindow,
  formatTime,
} from "../src/lib/format.js";

function parseTokensFromBlock(block: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const regex = /(--cd-[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  for (const match of block.matchAll(regex)) {
    const name = match[1];
    const value = match[2];
    if (name && value) {
      vars[name] = value.trim();
    }
  }
  return vars;
}

function relativeLuminance(hex: string): number {
  const normalized = hex.replace("#", "");
  if (normalized.length !== 6) {
    throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  }
  const channels = [0, 2, 4].map((offset) => {
    const byte = Number.parseInt(normalized.slice(offset, offset + 2), 16);
    const srgb = byte / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("Web Design System & Helpers", () => {
  it("U-UI-01 every declared text/bg and UI/bg token pair meets WCAG contrast in light and dark themes", () => {
    const css = readFileSync(
      resolve(import.meta.dirname, "../src/design/tokens.css"),
      "utf8",
    );
    const lightMatch = css.match(
      /:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/,
    );
    const darkMatch = css.match(/\n\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/);
    expect(lightMatch).toBeTruthy();
    expect(darkMatch).toBeTruthy();

    const themes = [
      { name: "light", tokens: parseTokensFromBlock(lightMatch![1]!) },
      { name: "dark", tokens: parseTokensFromBlock(darkMatch![1]!) },
    ] as const;

    const textPairs: Array<readonly [string, string]> = [
      ["--cd-text", "--cd-surface"],
      ["--cd-text", "--cd-surface-raised"],
      ["--cd-text", "--cd-surface-subtle"],
      ["--cd-text-muted", "--cd-surface"],
      ["--cd-text-muted", "--cd-surface-raised"],
      ["--cd-primary-contrast", "--cd-primary"],
      ["--cd-danger-contrast", "--cd-danger"],
      ["--cd-accent-text", "--cd-accent-soft"],
      ["--cd-success-text", "--cd-success-soft"],
      ["--cd-warning-text", "--cd-warning-soft"],
      ["--cd-danger-text", "--cd-danger-soft"],
      ["--cd-info-text", "--cd-info-soft"],
    ];

    const uiPairs: Array<readonly [string, string]> = [
      ["--cd-border", "--cd-surface"],
      ["--cd-border", "--cd-surface-raised"],
      ["--cd-primary", "--cd-surface-raised"],
      ["--cd-accent", "--cd-surface-raised"],
      ["--cd-danger", "--cd-surface-raised"],
      ["--cd-warning", "--cd-surface-raised"],
      ["--cd-success", "--cd-surface-raised"],
      ["--cd-info", "--cd-surface-raised"],
    ];

    for (const theme of themes) {
      for (const [fg, bg] of textPairs) {
        const fgColor = theme.tokens[fg];
        const bgColor = theme.tokens[bg];
        expect(fgColor, `${theme.name} missing ${fg}`).toBeDefined();
        expect(bgColor, `${theme.name} missing ${bg}`).toBeDefined();
        expect(
          contrastRatio(fgColor!, bgColor!),
          `${theme.name} ${fg} on ${bg}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      for (const [fg, bg] of uiPairs) {
        const fgColor = theme.tokens[fg];
        const bgColor = theme.tokens[bg];
        expect(fgColor, `${theme.name} missing ${fg}`).toBeDefined();
        expect(bgColor, `${theme.name} missing ${bg}`).toBeDefined();
        expect(
          contrastRatio(fgColor!, bgColor!),
          `${theme.name} UI ${fg} on ${bg}`,
        ).toBeGreaterThanOrEqual(3.0);
      }
    }
  });

  it("U-UI-02 friendlyMessage covers every shared ErrorCode without raw codes or status numbers", () => {
    const httpStatusPattern =
      /\b(400|401|403|404|409|410|422|500|502|503|504)\b/;
    const rawSnakeCodePattern = /\b[A-Z]+_[A-Z_]+\b/;

    for (const code of ERROR_CODES) {
      const msg = friendlyMessage(code);
      expect(msg.length, `empty message for ${code}`).toBeGreaterThan(10);
      expect(msg, `leaked code in ${code}`).not.toContain(code);
      expect(msg, `raw snake code in ${code}`).not.toMatch(rawSnakeCodePattern);
      expect(msg, `HTTP status in ${code}`).not.toMatch(httpStatusPattern);
    }

    const fallback = friendlyMessage("SOMETHING_UNSEEN");
    expect(fallback.length).toBeGreaterThan(10);
    expect(fallback).not.toContain("SOMETHING_UNSEEN");
  });

  it("U-UI-03 formatters handle paise/rupees en-IN, campus timezone windows, and countdown edge cases", () => {
    expect(formatMoney(0)).toBe("₹0");
    expect(formatMoney(18000)).toBe("₹180");
    expect(formatMoney(12550)).toBe("₹125.50");
    expect(formatMoney(12500000)).toBe("₹1,25,000");

    expect(formatTime("2026-12-09T07:30:00.000Z", "Asia/Kolkata")).toBe(
      "1:00 pm",
    );
    expect(
      formatPickupWindow(
        "2026-12-09T07:30:00.000Z",
        "2026-12-09T07:50:00.000Z",
        "Asia/Kolkata",
      ),
    ).toBe("1:00 to 1:20 pm");
    expect(
      formatPickupWindow(
        "2026-12-09T06:20:00.000Z",
        "2026-12-09T06:40:00.000Z",
        "Asia/Kolkata",
      ),
    ).toBe("11:50 am to 12:10 pm");

    expect(formatCountdown(0)).toBe("Expired");
    expect(formatCountdown(-12)).toBe("Expired");
    expect(formatCountdown(45)).toBe("45s");
    expect(formatCountdown(65)).toBe("1m 05s");
    expect(formatCountdown(3665)).toBe("1h 01m");
  });

  it("U-UI-04 status table covers every OrderStatus from shared", () => {
    expect(Object.keys(ORDER_STATUS_META).sort()).toEqual(
      [...ORDER_STATUSES].sort(),
    );
    expect(ORDER_STATUS_META.CONFIRMED.label).toBe("Confirmed");
    expect(ORDER_STATUS_META.ASSIGNED.label).toBe("Rider assigned");
    expect(ORDER_STATUS_META.AT_HUB.label).toBe("Rider at hub");
    expect(ORDER_STATUS_META.READY.label).toBe("Ready to pick up");
    expect(ORDER_STATUS_META.PICKED_UP.label).toBe("Picked up");
    expect(ORDER_STATUS_META.REDIRECTED.label).toBe("Moved to another hub");
    expect(ORDER_STATUS_META.FAILED_PICKUP.label).toBe("Pickup missed");
    expect(ORDER_STATUS_META.CANCELLED.label).toBe("Cancelled");
  });
});
