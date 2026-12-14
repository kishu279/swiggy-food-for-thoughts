import type { SocketConnectionState } from "../lib/realtime-mode.js";

export type { SocketConnectionState };

const LABELS: Record<
  SocketConnectionState,
  { label: string; colorVar: string }
> = {
  connected: { label: "Live", colorVar: "var(--cd-success)" },
  reconnecting: { label: "Reconnecting", colorVar: "var(--cd-warning)" },
  polling: {
    label: "Live (updates every 5 s)",
    colorVar: "var(--cd-info)",
  },
  offline: { label: "Offline", colorVar: "var(--cd-danger)" },
};

export function ConnectionDot({ state }: { state: SocketConnectionState }) {
  const meta = LABELS[state];
  return (
    <span
      className="cd-chip cd-chip-neutral"
      role="status"
      aria-live="polite"
      aria-label={`Live updates: ${meta.label}`}
    >
      <span
        aria-hidden="true"
        style={{
          width: "8px",
          height: "8px",
          borderRadius: "50%",
          background: meta.colorVar,
          display: "inline-block",
        }}
      />
      <span>{meta.label}</span>
    </span>
  );
}
