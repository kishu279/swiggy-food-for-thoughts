import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: 0,
  workers: 1,
  use: {
    baseURL: process.env.E2E_WEB_URL || "http://localhost:4173",
    viewport: { width: 390, height: 844 },
    headless: true,
  },
});
