# P10 Manual Verification Guide — Local Bundle & Live Vercel Demo

Use this guide either against the local plain-Node production artifact (`pnpm vercel:local`) or after deploying to Vercel (`https://<your-app>.vercel.app`).

---

## A. Local Single-Origin Production Artifact Check (`pnpm vercel:local`)

1. Start Docker infrastructure (Postgres + Redis):
   ```bash
   docker compose up -d
   ```
2. Run migrations and verify `pnpm deploy:migrate` safety or local seed:
   ```bash
   pnpm --filter @campus-drop/api exec prisma migrate deploy
   pnpm seed:demo
   ```
3. Start the built Vercel bundle locally under plain Node (`22.23.2`, no `tsx` on the server host):
   ```bash
   pnpm vercel:local --seed
   ```
   Wait for: `VERCEL_LOCAL_READY url=http://127.0.0.1:3080 deployTarget=vercel riskTickMode=lazy`.
   *(Tip: pass `--smoke` once for automated end-to-end verification.)*

---

## B. Two-Tab Browser Verification (Works Identically on Localhost or Live URL)

1. Open **Tab 1 (Student)**: `<BASE_URL>/login`.
   - Confirm the persistent top banner `"Demo with fictional data"` is visible.
   - Sign in as `Student` (`smoke-s1`). Notice **no staff code** is requested for students.
   - Navigate to **Order** (`/student/new`), pick `Main hostel gate`, select an open slot, pick a meal, and confirm order (`Pay at pickup (demo)`).
   - Stay on the tracking page (`/student/orders/<orderId>`): verify chip shows **Confirmed** and the live badge shows **Live** (or **Live (updates every 5 s)** if WebSockets are downgraded).
2. Open **Tab 2 (Staff / Rider)** (use an Incognito window or second browser profile so `cd_session` cookies do not overwrite Tab 1):
   - Visit `<BASE_URL>/login`, select **Hub**, enter your `DEMO_STAFF_CODE` (incorrect code gives a friendly unauthorized error).
   - Dispatch/assign the order slot to rider `smoke-r1` from `/hub` (or `POST /api/dispatch/slots/<slotId>/assign`).
   - Confirm **Tab 1** automatically advances to **Rider assigned** without reloading.
3. Complete handoff in **Tab 2** -> **Tab 1**:
   - Sign into **Tab 2** as **Rider** (`riderId = smoke-r1`, same `DEMO_STAFF_CODE`), open `/rider`, and click **Arrived at hub**.
   - Sign back into **Tab 2** as **Hub** (with `DEMO_STAFF_CODE`), open `/hub`, and click **Mark ready** on the student order.
   - **Tab 1** immediately displays the scannable QR code and expiry countdown ring.
   - Copy/scan the pickup token into Hub's scan box -> Hub shows success, **Tab 1** shows **Picked up** and prompts for feedback.
4. Submit rating `5` + tag `ON_TIME` in **Tab 1** -> confirm thank-you state.
