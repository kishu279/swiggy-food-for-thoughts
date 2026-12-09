import type { ReactNode } from "react";
import type { StatusTone } from "../design/status.js";
import { Icon, type IconName } from "./Icon.js";

const TONE_ICON: Record<StatusTone, IconName> = {
  info: "clock",
  success: "checkCircle",
  warning: "alertTriangle",
  danger: "alertTriangle",
  neutral: "clock",
};

export function Banner({
  tone = "info",
  title,
  children,
  onDismiss,
  live = "polite",
}: {
  tone?: StatusTone;
  title?: string;
  children: ReactNode;
  onDismiss?: () => void;
  live?: "polite" | "assertive" | "off";
}) {
  return (
    <div
      className={`cd-banner cd-chip-${tone}`}
      role={tone === "danger" ? "alert" : "status"}
      aria-live={live}
    >
      <div style={{ display: "flex", gap: "10px", alignItems: "flex-start" }}>
        <Icon name={TONE_ICON[tone]} size={18} />
        <div className="cd-stack-sm" style={{ gap: "4px" }}>
          {title ? <strong>{title}</strong> : null}
          <div>{children}</div>
        </div>
      </div>
      {onDismiss ? (
        <button
          type="button"
          className="cd-btn cd-btn-ghost"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          style={{ minHeight: "36px", padding: "0 8px" }}
        >
          <Icon name="x" size={16} />
        </button>
      ) : null}
    </div>
  );
}
