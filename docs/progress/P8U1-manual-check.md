# P8U1 Manual Check Guide

Follow these steps to inspect the redesigned student experience and design system in both mobile and desktop viewports against the isolated E2E stack (`campus_drop_e2e`, Redis DB `2`, API `:3101`, Web `:4173`).

## 1. Start the Isolated Environment

1. Ensure Docker Postgres and Redis are running:
   ```bash
   docker compose up -d
   ```
2. Seed the deterministic E2E dataset (`s1`..`s6`, all order statuses, full & low slots):
   ```bash
   pnpm ui:seed
   ```
3. Start both the isolated API (`http://localhost:3101`, `DEMO_CONTROLS=true`) and Vite preview (`http://localhost:4173`):
   ```bash
   pnpm ui:dev
   ```

## 2. Viewports to Check

1. Open `http://localhost:4173` in Chrome/Chromium DevTools:
   - **Mobile phone (`390×844`):** verify the single-row top bar, bottom tab bar (`Home`, `New order`, `Orders`, `Metrics`), zero horizontal scrolling, touch target sizes, and toggle the sun/moon icon to inspect both light and dark modes.
   - **Desktop (`1280×800`):** verify the bottom tab bar disappears, the left sidebar navigation appears, and cards/grids adapt cleanly to 2 columns.

## 3. Full Student Journey Checklist

1. **Login (`/login`):**
   - Pick **Student**, leave ID blank and click **Continue** → friendly inline error asks for student ID.
   - Sign in as `s1` → lands on `/student` showing active `READY` card (`Kaveri Tiffin House`).
2. **Track Ready & Copy QR (`/student/orders/:id`):**
   - Click **Track live status** → verify the 5-step stepper, QR image, live countdown ring, anonymous group card (`"Group reminders: allow a friendly nudge..."`), and **Copy pickup code** button (copies or reveals fallback select-all field).
3. **Inspect Seeded States:**
   - Sign out (**Log out** icon/button calls `POST /auth/logout` and returns to `/login`).
   - Sign in as `s2` → open **Orders** → inspect Active (`REDIRECTED` card `"Moved from Main Gate Hub (...) to Hostel Block A (...)"`) and Past (`CANCELLED`).
   - Sign in as `s6` → verify Home empty state (`No active pickup right now`), then open **Orders → Past** → open the `FAILED_PICKUP` order and check next-step guidance.
4. **Full New-Order Flow & Live Tracking (`/student/new`):**
   - Sign in as `stu-manual`. Click **Order for pickup**.
   - Select **Main Gate Hub**: check `Full` slot is disabled (`0 spots left`) and `Low` slot (`1 spot left`) displays amber warning meter.
   - Switch to **Academic Quad**, pick an open window, pick **Kaveri Tiffin House**, add `1x Crispy Masala Dosa` + `1x Filter Kaapi Flask` (`₹175`, **Pay at pickup (demo)**), click **Confirm order**.
   - On `/student/orders/:id`, note the order's `Confirmed` chip. In a second browser tab/window, log in as **Hub staff** (or use `curl` below to assign `slot-e2e-acad-open`):
     ```bash
     curl -s -c /tmp/hub.jar -H 'Content-Type: application/json' \
       -d '{"role":"hub"}' http://localhost:3101/auth/demo
     curl -s -b /tmp/hub.jar -H 'Content-Type: application/json' \
       -d '{"riderId":"rider-manual"}' http://localhost:3101/dispatch/slots/slot-e2e-acad-open/assign
     ```
   - Watch the student tab transition live from `Confirmed` → `Rider assigned` without reloading.
5. **Pickup & Feedback Sheet:**
   - Sign in as `s3` → **Orders → Past** → open `Monsoon Fresh Co.` (`PICKED_UP`) → click **Rate your pickup** → select 1–5 rating, optional tag, note (`280` counter) → submit → verify thank-you state and read-only display. (Submitting a second time cleanly shows the already-rated notice on `409`.)
6. **Generated Screenshots:**
   - Run `pnpm ui:seed && pnpm ui:shots` to regenerate all 51 PNGs under `docs/progress/screens/` (`docs/progress/screens-manifest.md`).

---

## 4. Review Rubric (fill in and paste into your `P8U2` prompt)

Score each `1` (needs work) to `5` (great):
- **Clarity:** `[ / 5]`
- **Visual hierarchy:** `[ / 5]`
- **Consistency (tokens, spacing, icons, tone):** `[ / 5]`
- **Polish & delight:** `[ / 5]`

**What to adjust in P8U2:**
- `<list specific visual/UX tweaks here>`
