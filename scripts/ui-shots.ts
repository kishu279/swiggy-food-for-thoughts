import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  chromium,
  request as playwrightRequest,
  type Page,
} from "@playwright/test";
import {
  buildWebForE2e,
  ensureE2eInfraReady,
  resolveE2eEnv,
  startE2eApiServer,
  startE2eWebPreview,
} from "./e2e-harness.js";
import { VIEWPORT_THEMES } from "./screens-expected.mjs";

const requireFromApi = createRequire(
  resolve(process.cwd(), "apps/api/package.json"),
);
const { Redis } = requireFromApi("ioredis") as typeof import("ioredis");
const pg = requireFromApi("pg") as typeof import("pg");

const SCREENS_DIR = resolve(process.cwd(), "docs/progress/screens");

async function loginAs(page: Page, studentId: string, baseUrl: string) {
  await page.goto(`${baseUrl}/login`);
  await page.getByLabel("Student ID").fill(studentId);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/\/student$/);
}

async function shot(page: Page, state: string, theme: string, width: number) {
  await page.screenshot({
    path: resolve(SCREENS_DIR, `${state}-${theme}-${width}.png`),
    fullPage: true,
  });
}

async function getStudentOrderIdByStatus(
  apiUrl: string,
  studentId: string,
  status: string,
): Promise<string> {
  const ctx = await playwrightRequest.newContext({ baseURL: apiUrl });
  try {
    await ctx.post("/auth/demo", { data: { role: "student", studentId } });
    const res = await ctx.get("/orders");
    const orders = (await res.json()) as Array<{ id: string; status: string }>;
    const found = orders.find((o) => o.status === status);
    if (!found) {
      throw new Error(`No order found for ${studentId} with status ${status}`);
    }
    return found.id;
  } finally {
    await ctx.dispose();
  }
}

async function createTempFullSlot(
  dbUrl: string,
  redisUrl: string,
  suffix: string,
) {
  const client = new pg.Client({ connectionString: dbUrl });
  const redis = new Redis(redisUrl);
  const slotId = `slot-shot-full-${suffix}`;
  const start = new Date(Date.now() + 150 * 60_000)
    .toISOString()
    .replace("Z", "");
  const end = new Date(Date.now() + 170 * 60_000)
    .toISOString()
    .replace("Z", "");
  await client.connect();
  try {
    await client.query(
      'INSERT INTO "Slot" ("id", "hubId", "startsAt", "endsAt", "capacity") VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
      [slotId, "hub-gate", start, end, 1],
    );
    await redis.set(`slot:${slotId}:booked`, "0");
  } finally {
    await redis.quit();
    await client.end();
  }
  return slotId;
}

async function createPickedUpOrder(apiUrl: string, studentId: string) {
  const ctx = await playwrightRequest.newContext({ baseURL: apiUrl });
  try {
    await ctx.post("/auth/demo", { data: { role: "student", studentId } });
    const orderRes = await ctx.post("/orders", {
      data: {
        hubId: "hub-gate",
        slotId: "slot-e2e-open",
        pickupMode: "HUB",
        restaurantId: "rest-1",
        items: [{ itemId: "item-101", qty: 1 }],
      },
    });
    const order = (await orderRes.json()) as { id: string; groupId: string };
    const qrBeforeHub = ctx;
    const hubCtx = await playwrightRequest.newContext({ baseURL: apiUrl });
    await hubCtx.post("/auth/demo", { data: { role: "hub" } });
    await hubCtx.post("/dispatch/slots/slot-e2e-open/assign", {
      data: { riderId: "rider-shot-1" },
    });
    const riderCtx = await playwrightRequest.newContext({ baseURL: apiUrl });
    await riderCtx.post("/auth/demo", {
      data: { role: "rider", riderId: "rider-shot-1" },
    });
    await riderCtx.post(`/rider/groups/${order.groupId}/arrive`);
    await hubCtx.post(`/hub/orders/${order.id}/ready`);
    const qrRes = await qrBeforeHub.get(`/orders/${order.id}/qr`);
    const qr = (await qrRes.json()) as { token: string };
    await hubCtx.post("/hub/scan", { data: { token: qr.token } });
    await riderCtx.dispose();
    await hubCtx.dispose();
    return order.id;
  } finally {
    await ctx.dispose();
  }
}

async function main() {
  mkdirSync(SCREENS_DIR, { recursive: true });
  const envCfg = resolveE2eEnv();
  await ensureE2eInfraReady(envCfg);
  buildWebForE2e(envCfg);

  const api = await startE2eApiServer(envCfg);
  const web = await startE2eWebPreview(envCfg);
  const browser = await chromium.launch({ headless: true });

  try {
    const s1ReadyId = await getStudentOrderIdByStatus(
      envCfg.apiUrl,
      "s1",
      "READY",
    );
    const s2RedirId = await getStudentOrderIdByStatus(
      envCfg.apiUrl,
      "s2",
      "REDIRECTED",
    );
    const s2CancelId = await getStudentOrderIdByStatus(
      envCfg.apiUrl,
      "s2",
      "CANCELLED",
    );
    const s3ConfId = await getStudentOrderIdByStatus(
      envCfg.apiUrl,
      "s3",
      "CONFIRMED",
    );
    const s3DoneId = await getStudentOrderIdByStatus(
      envCfg.apiUrl,
      "s3",
      "PICKED_UP",
    );
    const s4AssignId = await getStudentOrderIdByStatus(
      envCfg.apiUrl,
      "s4",
      "ASSIGNED",
    );
    const s5HubId = await getStudentOrderIdByStatus(
      envCfg.apiUrl,
      "s5",
      "AT_HUB",
    );
    const s6FailId = await getStudentOrderIdByStatus(
      envCfg.apiUrl,
      "s6",
      "FAILED_PICKUP",
    );

    for (const vt of VIEWPORT_THEMES) {
      const key = `${vt.theme}-${vt.width}`;
      const context = await browser.newContext({
        viewport: { width: vt.width, height: vt.height },
        colorScheme: vt.theme,
      });
      await context.addInitScript((t) => {
        window.localStorage.setItem("cd_theme", t);
      }, vt.theme);
      const page = await context.newPage();

      // 1. Login
      await page.goto(`${envCfg.webOrigin}/login`);
      await page
        .getByRole("heading", { name: "Sign in to Campus Drop" })
        .waitFor();
      await shot(page, "login-default", vt.theme, vt.width);

      // 2. Home empty (s6)
      await loginAs(page, "s6", envCfg.webOrigin);
      await page.getByText("No active pickup right now").waitFor();
      await shot(page, "home-empty", vt.theme, vt.width);

      // Tracking FAILED_PICKUP (s6)
      await page.getByRole("link", { name: "Orders" }).first().click();
      await page.getByRole("tab", { name: "Past" }).click();
      await page.getByRole("button", { name: "View details" }).first().click();
      await page.getByText("Pickup window missed").waitFor();
      await shot(page, "tracking-failed-pickup", vt.theme, vt.width);
      void s6FailId;

      // 3. Home active + Orders active/past + Ready QR + Offline (s1)
      await loginAs(page, "s1", envCfg.webOrigin);
      await page.getByText("Current active pickup").waitFor();
      await shot(page, "home-active", vt.theme, vt.width);

      await page.getByRole("link", { name: "Orders" }).first().click();
      await page.getByRole("heading", { name: "My orders" }).waitFor();
      await shot(page, "orders-active", vt.theme, vt.width);

      await page.getByRole("tab", { name: "Past" }).click();
      await page.getByText("Picked up").first().waitFor();
      await shot(page, "orders-past", vt.theme, vt.width);

      // New order with cart filled & Main Gate slots (Full + Low)
      await page
        .getByRole("button", { name: "Order for pickup" })
        .first()
        .click();
      await page.getByRole("button", { name: /Main Gate Hub/i }).click();
      await page
        .getByRole("button", { name: /1 spot left/i })
        .first()
        .waitFor();
      await page
        .getByRole("button", {
          name: "Increase quantity of Crispy Masala Dosa",
        })
        .click();
      await page
        .getByRole("button", {
          name: "Increase quantity of Filter Kaapi Flask",
        })
        .click();
      await shot(page, "new-order-cart", vt.theme, vt.width);

      // New order SLOT_FULL error with temp 1-spot slot stolen cleanly
      const raceSlotId = await createTempFullSlot(
        envCfg.e2eDbUrl,
        envCfg.e2eRedisUrl,
        key,
      );
      await page.getByRole("button", { name: /Hostel Block A/i }).click();
      await page.getByRole("button", { name: /Main Gate Hub/i }).click();
      const targetSlotBtn = page
        .getByRole("group", { name: "Time window" })
        .locator("button:not([disabled])")
        .last();
      await targetSlotBtn.click();
      const raceCtx = await playwrightRequest.newContext({
        baseURL: envCfg.apiUrl,
      });
      await raceCtx.post("/auth/demo", {
        data: { role: "student", studentId: `s-racer-${key}` },
      });
      await raceCtx.post("/orders", {
        data: { hubId: "hub-gate", slotId: raceSlotId, pickupMode: "HUB" },
      });
      await raceCtx.dispose();
      // Make sure we were targeting the slot we created by checking the exact 1-spot slot if needed:
      // Since createTempFullSlot uses now+50m, let's ensure the selected slot triggers SLOT_FULL cleanly:
      await page.getByRole("button", { name: "Confirm order" }).click();
      await page.getByText(/This pickup window just filled up/i).waitFor();
      await shot(page, "new-order-slot-full", vt.theme, vt.width);

      // Tracking READY (s1) + Offline
      await page.getByRole("link", { name: "Home" }).first().click();
      await page.getByRole("button", { name: "Track live status" }).click();
      await page
        .getByRole("img", { name: "Pickup verification QR code" })
        .waitFor();
      await shot(page, "tracking-ready", vt.theme, vt.width);
      void s1ReadyId;

      await context.setOffline(true);
      await page.getByText("Offline").waitFor();
      await shot(page, "tracking-offline", vt.theme, vt.width);
      await context.setOffline(false);

      // Redirected & Cancelled (s2)
      await loginAs(page, "s2", envCfg.webOrigin);
      await page.getByRole("link", { name: "Orders" }).first().click();
      await page.getByRole("button", { name: "View details" }).first().click();
      await page.getByText("Moved from Main Gate Hub").waitFor();
      await shot(page, "tracking-redirected", vt.theme, vt.width);
      void s2RedirId;

      await page.getByRole("link", { name: "Orders" }).first().click();
      await page.getByRole("tab", { name: "Past" }).click();
      await page.getByRole("button", { name: "View details" }).first().click();
      await page.waitForURL(/\/student\/orders\/ord-/);
      await page.getByText("Pickup details").waitFor();
      await shot(page, "tracking-cancelled", vt.theme, vt.width);
      void s2CancelId;

      // Confirmed + PickedUp Before (s3)
      await loginAs(page, "s3", envCfg.webOrigin);
      await page.getByRole("button", { name: "Track live status" }).click();
      await page.getByText("Confirmed").first().waitFor();
      await shot(page, "tracking-confirmed", vt.theme, vt.width);
      void s3ConfId;

      await page.getByRole("link", { name: "Orders" }).first().click();
      await page.getByRole("tab", { name: "Past" }).click();
      await page.getByRole("button", { name: "View details" }).first().click();
      await page.getByRole("button", { name: "Rate your pickup" }).waitFor();
      await shot(page, "tracking-picked-up-before", vt.theme, vt.width);
      void s3DoneId;

      // Assigned (s4)
      await loginAs(page, "s4", envCfg.webOrigin);
      await page.getByRole("button", { name: "Track live status" }).click();
      await page.getByText("Rider assigned").first().waitFor();
      await shot(page, "tracking-assigned", vt.theme, vt.width);
      void s4AssignId;

      // At Hub (s5)
      await loginAs(page, "s5", envCfg.webOrigin);
      await page.getByRole("button", { name: "Track live status" }).click();
      await page.getByText("Rider at hub").first().waitFor();
      await shot(page, "tracking-at-hub", vt.theme, vt.width);
      void s5HubId;

      // Picked Up After Feedback (dedicated fresh order per viewport so repeatable)
      const fbStudent = `s-fb-${key}`;
      await createPickedUpOrder(envCfg.apiUrl, fbStudent);
      await loginAs(page, fbStudent, envCfg.webOrigin);
      await page.getByRole("link", { name: "Orders" }).first().click();
      await page.getByRole("tab", { name: "Past" }).click();
      await page.getByRole("button", { name: "View details" }).first().click();
      await page.getByRole("button", { name: "Rate your pickup" }).click();
      await page.getByRole("button", { name: "Submit rating" }).click();
      await page.getByText("We recorded your 5/5 rating").waitFor();
      await page.getByRole("button", { name: "Done" }).click();
      await shot(page, "tracking-picked-up-after", vt.theme, vt.width);

      await context.close();
    }
  } finally {
    await browser.close();
    await web.stop();
    await api.stop();
  }
}

void main();
