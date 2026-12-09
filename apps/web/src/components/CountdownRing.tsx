export function CountdownRing({
  remainingSeconds,
  totalSeconds,
  label,
}: {
  remainingSeconds: number;
  totalSeconds: number;
  label: string;
}) {
  const radius = 18;
  const circumference = 2 * Math.PI * radius;
  const ratio =
    totalSeconds > 0
      ? Math.max(0, Math.min(1, remainingSeconds / totalSeconds))
      : 0;
  const dashOffset = circumference * (1 - ratio);

  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: "10px" }}>
      <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
        <circle
          cx="22"
          cy="22"
          r={radius}
          fill="none"
          stroke="var(--cd-border-subtle)"
          strokeWidth="4"
        />
        <circle
          cx="22"
          cy="22"
          r={radius}
          fill="none"
          stroke={
            remainingSeconds <= 60 ? "var(--cd-warning)" : "var(--cd-primary)"
          }
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 22 22)"
        />
      </svg>
      <span
        className="cd-mono"
        style={{ fontWeight: 700, fontSize: "0.95rem" }}
      >
        {label}
      </span>
    </div>
  );
}
