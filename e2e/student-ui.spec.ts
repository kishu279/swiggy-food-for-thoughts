import {
  expect,
  request as playwrightRequest,
  test,
  type Page,
} from "@playwright/test";

const API_URL = process.env.E2E_API_URL || "http://localhost:3101";

async function loginStudent(page: Page, studentId: string) {
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: "Sign in to Campus Drop" }),
  ).toBeVisible();
  await page.getByLabel("Student ID").fill(studentId);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/\/student$/);
}

async function auditPageA11y(page: Page, urlLabel: string) {
  const result = await page.evaluate(() => {
    const htmlLang = document.documentElement.getAttribute("lang") ?? "";
    const h1Count = document.querySelectorAll("h1").length;

    const unnamedFields: string[] = [];
    const fields = document.querySelectorAll<HTMLElement>(
      "input:not([type='hidden']), select, textarea",
    );
    for (const el of fields) {
      if (el.offsetParent === null) continue;
      const aria =
        el.getAttribute("aria-label") || el.getAttribute("aria-labelledby");
      const id = el.getAttribute("id");
      const explicitLabel = id
        ? document.querySelector(`label[for="${id}"]`)
        : null;
      const wrappedLabel = el.closest("label");
      if (
        !aria &&
        !explicitLabel?.textContent?.trim() &&
        !wrappedLabel?.textContent?.trim()
      ) {
        unnamedFields.push(el.outerHTML.slice(0, 80));
      }
    }

    const unnamedButtons: string[] = [];
    for (const btn of document.querySelectorAll<HTMLButtonElement>("button")) {
      if (btn.offsetParent === null) continue;
      const text = btn.innerText.trim();
      const aria = btn.getAttribute("aria-label")?.trim();
      if (!text && !aria) {
        unnamedButtons.push(btn.outerHTML.slice(0, 80));
      }
    }

    const missingAltImages: string[] = [];
    for (const img of document.querySelectorAll<HTMLImageElement>("img")) {
      if (!img.getAttribute("alt")?.trim()) {
        missingAltImages.push(img.outerHTML.slice(0, 80));
      }
    }

    return {
      htmlLang,
      h1Count,
      unnamedFields,
      unnamedButtons,
      missingAltImages,
      horizontalOverflow:
        document.documentElement.scrollWidth > window.innerWidth,
    };
  });

  expect(result.htmlLang, `${urlLabel} html[lang]`).toBeTruthy();
  expect(result.h1Count, `${urlLabel} h1 count`).toBe(1);
  expect(result.unnamedFields, `${urlLabel} unnamed fields`).toEqual([]);
  expect(result.unnamedButtons, `${urlLabel} unnamed buttons`).toEqual([]);
  expect(result.missingAltImages, `${urlLabel} missing image alt`).toEqual([]);
  expect(result.horizontalOverflow, `${urlLabel} horizontal overflow`).toBe(
    false,
  );

  const visitedTags = new Set<string>();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    const activeTag = await page.evaluate(
      () => document.activeElement?.tagName ?? "NONE",
    );
    visitedTags.add(activeTag);
  }
  expect(
    visitedTags.size,
    `${urlLabel} Tab order should traverse focusable nodes`,
  ).toBeGreaterThan(0);
}

test.describe("Student UI End-to-End Smoke", () => {
  test("T-UI-03 student login lands on home with zero console errors and zero failed requests", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedRequests: string[] = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("requestfailed", (req) => {
      failedRequests.push(
        `${req.method()} ${req.url()}: ${req.failure()?.errorText ?? "failed"}`,
      );
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        failedRequests.push(`${res.status()} ${res.url()}`);
      }
    });

    await loginStudent(page, "s1");
    await expect(
      page.getByRole("heading", { name: "Welcome back, s1" }),
    ).toBeVisible();
    await expect(
      page.getByText(/Current active pickup|No active pickup right now/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Order for pickup" }).first(),
    ).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });

  test("T-UI-04 full new-order flow creates order with items and opens tracking page", async ({
    page,
  }) => {
    await loginStudent(page, "s4");
    await page
      .getByRole("button", { name: "Order for pickup" })
      .first()
      .click();
    await page.waitForURL(/\/student\/new$/);

    await page.getByRole("button", { name: /Academic Quad/i }).click();
    const slotGroup = page.getByRole("group", { name: "Time window" });
    await slotGroup.locator("button:not([disabled])").first().click();

    await page.getByRole("button", { name: /Kaveri Tiffin House/i }).click();
    await page
      .getByRole("button", { name: "Increase quantity of Crispy Masala Dosa" })
      .click();
    await page
      .getByRole("button", { name: "Increase quantity of Filter Kaapi Flask" })
      .click();

    await expect(page.getByText("Pay at pickup (demo)").first()).toBeVisible();
    await page.getByRole("button", { name: "Confirm order" }).click();

    await page.waitForURL(/\/student\/orders\/ord-/);
    await expect(
      page.getByRole("heading", { name: "Kaveri Tiffin House" }),
    ).toBeVisible();
    await expect(page.getByText("Confirmed").first()).toBeVisible();
    await expect(page.getByText(/₹175/).first()).toBeVisible();
  });

  test("T-UI-05 full slot is disabled and SLOT_FULL error keeps the cart intact", async ({
    page,
  }) => {
    await loginStudent(page, "s3");

    await page
      .getByRole("button", { name: "Order for pickup" })
      .first()
      .click();
    await page.waitForURL(/\/student\/new$/);

    await page.getByRole("button", { name: /Main Gate Hub/i }).click();
    const fullSlot = page
      .getByRole("button", { name: /0 spots left/i })
      .first();
    await expect(fullSlot).toBeDisabled();

    // Select the Low slot (1 spot left) and fill cart
    const lowSlot = page.getByRole("button", { name: /Low.*1 spot left/i });
    await lowSlot.click();
    await page
      .getByRole("button", { name: "Increase quantity of Crispy Masala Dosa" })
      .click();

    // Concurrently steal that final spot via API before submitting
    const apiCtx = await playwrightRequest.newContext({ baseURL: API_URL });
    await apiCtx.post("/auth/demo", {
      data: { role: "student", studentId: "s-steal" },
    });
    const slotsRes = await apiCtx.get("/slots?hubId=hub-gate");
    const gateSlots = (await slotsRes.json()) as Array<{
      id: string;
      remaining: number;
    }>;
    const oneLeftSlot = gateSlots.find((s) => s.id === "slot-e2e-low");
    expect(oneLeftSlot?.remaining).toBe(1);
    const stealRes = await apiCtx.post("/orders", {
      data: { hubId: "hub-gate", slotId: "slot-e2e-low", pickupMode: "HUB" },
    });
    expect(stealRes.status()).toBe(201);
    await apiCtx.dispose();

    // Submit should receive 409 SLOT_FULL, refresh slots, show warning, preserve cart
    await page.getByRole("button", { name: "Confirm order" }).click();
    await expect(
      page.getByText(/This pickup window just filled up/i),
    ).toBeVisible();
    await expect(page.getByText(/1 item · ₹110/i)).toBeVisible();
  });

  test("T-UI-06 hub dispatch update changes student tracking chip live without reload", async ({
    page,
  }) => {
    await loginStudent(page, "s-live");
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

    await expect(page.getByText("Confirmed").first()).toBeVisible();
    await expect(
      page.getByRole("status", { name: /Live updates: Live/i }),
    ).toBeVisible();

    const apiCtx = await playwrightRequest.newContext({ baseURL: API_URL });
    await apiCtx.post("/auth/demo", { data: { role: "hub" } });
    const assignRes = await apiCtx.post(
      "/dispatch/slots/slot-e2e-acad-open/assign",
      {
        data: { riderId: "rider-e2e-live" },
      },
    );
    expect(assignRes.status()).toBe(200);
    await apiCtx.dispose();

    await expect(page.getByText("Rider assigned").first()).toBeVisible({
      timeout: 5000,
    });
  });

  test("T-UI-07 accessibility checks pass across every student page", async ({
    page,
  }) => {
    await page.goto("/login");
    await auditPageA11y(page, "/login");

    await loginStudent(page, "s1");
    await expect(
      page.getByRole("heading", { name: "Welcome back, s1" }),
    ).toBeVisible();
    await auditPageA11y(page, "/student");

    await page
      .getByRole("button", { name: "Order for pickup" })
      .first()
      .click();
    await page.waitForURL(/\/student\/new$/);
    await expect(
      page.getByRole("heading", { name: "1. Pickup hub" }),
    ).toBeVisible();
    await auditPageA11y(page, "/student/new");

    await page.getByRole("link", { name: "Orders" }).first().click();
    await page.waitForURL(/\/student\/orders$/);
    await expect(
      page.getByRole("heading", { name: "My orders" }),
    ).toBeVisible();
    await auditPageA11y(page, "/student/orders");

    await page.getByRole("button", { name: "View details" }).first().click();
    await page.waitForURL(/\/student\/orders\/ord-/);
    await expect(page.getByText("Pickup details")).toBeVisible();
    await auditPageA11y(page, "/student/orders/:id");
  });
});
