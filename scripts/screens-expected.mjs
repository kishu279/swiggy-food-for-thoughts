export const SCREEN_STATES = [
  "login-default",
  "home-empty",
  "home-active",
  "new-order-cart",
  "new-order-slot-full",
  "orders-active",
  "orders-past",
  "tracking-confirmed",
  "tracking-assigned",
  "tracking-at-hub",
  "tracking-ready",
  "tracking-picked-up-before",
  "tracking-picked-up-after",
  "tracking-redirected",
  "tracking-failed-pickup",
  "tracking-cancelled",
  "tracking-offline",
];

export const VIEWPORT_THEMES = [
  { theme: "light", width: 390, height: 844 },
  { theme: "dark", width: 390, height: 844 },
  { theme: "light", width: 1280, height: 800 },
];

export function getExpectedScreenFiles() {
  const files = [];
  for (const state of SCREEN_STATES) {
    for (const vt of VIEWPORT_THEMES) {
      files.push(`${state}-${vt.theme}-${vt.width}.png`);
    }
  }
  return files;
}
