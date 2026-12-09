export const DEFAULT_CAMPUS_TZ = "Asia/Kolkata";

export function getCampusTimeZone(): string {
  const configured =
    typeof import.meta !== "undefined" && import.meta.env
      ? import.meta.env.VITE_CAMPUS_TZ
      : undefined;
  return configured && configured.trim().length > 0
    ? configured.trim()
    : DEFAULT_CAMPUS_TZ;
}

export function formatMoney(minorUnits: number): string {
  const rupees = minorUnits / 100;
  const isWhole = minorUnits % 100 === 0;
  const formatted = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(rupees);
  return `₹${formatted}`;
}

export function formatTime(
  value: string | Date,
  timeZone: string = getCampusTimeZone(),
): string {
  const date = typeof value === "string" ? new Date(value) : value;
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date);

  const hour = parts.find((p) => p.type === "hour")?.value ?? "";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "";
  const dayPeriod = (
    parts.find((p) => p.type === "dayPeriod")?.value ?? ""
  ).toLowerCase();

  return `${hour}:${minute} ${dayPeriod}`.trim();
}

export function formatPickupWindow(
  startsAt: string | Date,
  endsAt: string | Date,
  timeZone: string = getCampusTimeZone(),
): string {
  const startLabel = formatTime(startsAt, timeZone);
  const endLabel = formatTime(endsAt, timeZone);
  const startParts = startLabel.split(" ");
  const endParts = endLabel.split(" ");
  if (
    startParts.length === 2 &&
    endParts.length === 2 &&
    startParts[1] === endParts[1]
  ) {
    return `${startParts[0]} to ${endParts[0]} ${endParts[1]}`;
  }
  return `${startLabel} to ${endLabel}`;
}

export function formatCountdown(remainingSeconds: number): string {
  if (remainingSeconds <= 0) {
    return "Expired";
  }
  const rounded = Math.floor(remainingSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }
  return `${seconds}s`;
}
