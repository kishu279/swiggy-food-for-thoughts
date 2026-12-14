import { expect, request as playwrightRequest, test } from "@playwright/test";

const API_URL = process.env.E2E_API_URL || "http://localhost:3101";

test.describe("Realtime Polling Fallback & Demo Banner", () => {
  test("T-DP-11 poll mode opens zero websockets, shows polling indicator and demo banner, and updates live within 8s", async ({
    page,
  }) => {
    let webSocketAttempts = 0;
    page.on("websocket", () => {
      webSocketAttempts += 1;
    });

    await page.goto("/login");
    await expect(page.getByText("Demo with fictional data")).toBeVisible();
    await page.getByLabel("Student ID").fill("s-poll");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(/\/student$/);

    await page
      .getByRole("button", { name: "Order for pickup" })
      .first()
      .click();
    await page.waitForURL(/\/student\/new$/);

    await page.getByRole("button", { name: /Academic Quad/i }).click();
    const slotGroup = page.getByRole("group", { name: "Time window" });
    await slotGroup.locator("button:not([disabled])").first().click();
    await page
      .getByRole("button", { name: "Increase quantity of Crispy Masala Dosa" })
      .click();
    await page.getByRole("button", { name: "Confirm order" }).click();
    await page.waitForURL(/\/student\/orders\/ord-/);

    const urlMatch = page.url().match(/\/student\/orders\/(ord-[^/?#]+)/);
    const orderId = urlMatch?.[1];
    expect(orderId).toBeTruthy();

    await expect(page.getByText("Confirmed").first()).toBeVisible();
    await expect(
      page.getByRole("status", {
        name: "Live updates: Live (updates every 5 s)",
      }),
    ).toBeVisible();
    expect(webSocketAttempts).toBe(0);

    // Fetch exact slotId of this order, then dispatch from hub
    const studentApi = await playwrightRequest.newContext({ baseURL: API_URL });
    await studentApi.post("/auth/demo", {
      data: { role: "student", studentId: "s-poll" },
    });
    const orderRes = await studentApi.get(`/orders/${orderId}`);
    expect(orderRes.status()).toBe(200);
    const orderJson = (await orderRes.json()) as { slotId: string };
    await studentApi.dispose();

    const hubApi = await playwrightRequest.newContext({ baseURL: API_URL });
    await hubApi.post("/auth/demo", { data: { role: "hub" } });
    const assignRes = await hubApi.post(
      `/dispatch/slots/${orderJson.slotId}/assign`,
      {
        data: { riderId: "rider-e2e-poll" },
      },
    );
    expect(assignRes.status()).toBe(200);
    await hubApi.dispose();

    await expect(page.getByText("Rider assigned").first()).toBeVisible({
      timeout: 8000,
    });
    expect(webSocketAttempts).toBe(0);
  });
});
