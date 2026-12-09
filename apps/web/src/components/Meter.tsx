export function Meter({
  value,
  max,
  label,
}: {
  value: number;
  max: number;
  label: string;
}) {
  const safeMax = Math.max(1, max);
  const ratio = Math.min(1, Math.max(0, value / safeMax));
  const remaining = Math.max(0, max - value);
  const stateClass = remaining === 0 ? "is-full" : ratio >= 0.8 ? "is-low" : "";

  return (
    <div className="cd-meter-track">
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.min(max, value)}
        className={`cd-meter-fill ${stateClass}`.trim()}
        style={{ width: `${Math.round(ratio * 100)}%` }}
      />
    </div>
  );
}
