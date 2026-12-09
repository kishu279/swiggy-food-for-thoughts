export type IconName =
  | "home"
  | "plus"
  | "orders"
  | "clock"
  | "check"
  | "checkCircle"
  | "bike"
  | "mapPin"
  | "qr"
  | "packageCheck"
  | "route"
  | "alertTriangle"
  | "xCircle"
  | "x"
  | "sun"
  | "moon"
  | "logout"
  | "copy"
  | "refresh"
  | "user"
  | "shield"
  | "chevronRight"
  | "star"
  | "minus";

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="9" fill="currentColor" opacity="0.14" />
      <path
        d="M16 5.5C11.306 5.5 7.5 9.306 7.5 14c0 6.1 8.5 12.5 8.5 12.5s8.5-6.4 8.5-12.5c0-4.694-3.806-8.5-8.5-8.5Z"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <circle cx="16" cy="14" r="3" fill="currentColor" />
    </svg>
  );
}

const PATHS: Record<IconName, string> = {
  home: "M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1v-9.5Z",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  orders: "M6 4h12l2 4v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8l2-4Zm0 4h12M9 12h6",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-13v4l3 2",
  check: "M5 13l4 4L19 7",
  checkCircle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm-3.5-9 2.5 2.5 4.5-5",
  bike: "M5.5 17.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm13 0a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM9 14l3-6h3l2.5 6M12 8h2",
  mapPin:
    "M12 21s7-5.8 7-11a7 7 0 1 0-14 0c0 5.2 7 11 7 11Zm0-8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  qr: "M4 4h6v6H4V4Zm10 0h6v6h-6V4ZM4 14h6v6H4v-6Zm10 3h3m3 0v3m-6-6v3m3 3h3",
  packageCheck:
    "M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Zm0 9 8-4.5M12 12v9m0-9L4 7.5",
  route:
    "M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 17h5a3 3 0 0 0 3-3V9",
  alertTriangle: "M12 4 3 19h18L12 4Zm0 6v4m0 3h.01",
  xCircle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm-3-6 6-6m0 6-6-6",
  x: "M6 6l12 12M18 6 6 18",
  sun: "M12 3v2m0 14v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M3 12h2m14 0h2M4.9 19.1l1.4-1.4m11.4-11.4 1.4-1.4M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
  moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4m7 14 5-5-5-5m5 5H9",
  copy: "M9 9h10v11H9V9Zm-4 6H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v1",
  refresh: "M20 12a8 8 0 1 1-2.3-5.6L20 9m0-5v5h-5",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0",
  shield: "M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z",
  chevronRight: "M9 6l6 6-6 6",
  star: "M12 3.5 14.8 9l6 .9-4.4 4.2 1 6L12 17.2 6.6 20l1-6L3.2 9.9l6-.9L12 3.5Z",
};

export function Icon({
  name,
  size = 18,
  filled = false,
}: {
  name: IconName;
  size?: number;
  filled?: boolean;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
