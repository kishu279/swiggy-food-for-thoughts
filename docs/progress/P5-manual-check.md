# P5 Manual Check — Full Pickup & QR Verification Flow

## 1. Start Commands

```bash
docker compose up -d --wait
pnpm --filter @campus-drop/api exec prisma migrate deploy
pnpm --filter @campus-drop/api exec prisma db seed
# Terminal 1 (API):
pnpm --filter @campus-drop/api exec tsx --env-file=../../.env src/index.ts
# Terminal 2 (Web):
pnpm --filter @campus-drop/web exec vite
```

> Make sure your gitignored `.env` has a real `QR_SECRET` generated with `openssl rand -hex 32` (32+ chars).

## 2. Browser Tabs & Logins

Open 3 browser windows/profiles (so cookies do not overwrite each other):

- **Tab A (Student):** `http://localhost:5173/` -> Role: **Student**, Student ID: `stu-1` -> navigates to `/orders`.
- **Tab B (Rider):** `http://localhost:5173/` -> Role: **Rider**, Rider ID: `rider-1` -> navigates to `/rider`.
- **Tab C (Hub Staff):** `http://localhost:5173/` -> Role: **Hub Staff** -> navigates to `/hub`.

## 3. End-to-End Flow

1. **Student places order (Tab A):**
   - On `/orders`, pick a hub and the first slot, click **Place Order**.
   - **Expected in Tab A:** Navigates to `/orders/<orderId>`, shows `Live connected`, Order status `CONFIRMED`, Group status `FORMING`.
2. **Dispatch assigns rider (Terminal 3 via curl):**
   ```bash
   curl -s -c /tmp/hub.cookies -X POST http://localhost:3000/auth/demo \
     -H 'Content-Type: application/json' -d '{"role":"hub"}'
   curl -s -b /tmp/hub.cookies -X POST http://localhost:3000/dispatch/slots/<slotId>/assign \
     -H 'Content-Type: application/json' -d '{"riderId":"rider-1"}'
   ```
   - **Expected in Tab A:** Order status updates live to `ASSIGNED`; Group status updates live to `ASSIGNED`.
3. **Rider arrives at hub (Tab B):**
   - Refresh `/rider` on Tab B. The assigned group appears with `pending arrival: 1`.
   - Click **Arrived at hub**.
   - **Expected in Tab B:** Confirmation `Marked 1 order(s) AT_HUB for group ...`, button disables.
   - **Expected in Tab A:** Order status updates live to `AT_HUB`; Group status updates live to `AT_HUB`.
4. **Hub marks order ready (Tab C):**
   - Refresh `/hub` on Tab C. The order appears under `Hub Orders` with status `AT_HUB`.
   - Click **Mark ready**.
   - **Expected in Tab C:** Order moves to `READY` (`Awaiting pickup`).
   - **Expected in Tab A:** Order status updates live to `READY`, **Pickup QR Code** section appears with QR image, live expiry countdown, and **Signed Pickup Token** field. Copy the token from Tab A.
5. **Hub scans token (Tab C):**
   - Paste the signed token into **Pickup Token** on `/hub` and click **Verify & Pick Up**.
   - **Expected in Tab C:** Green banner `Picked up: <orderId>`, order leaves the `AT_HUB / READY` list.
   - **Expected in Tab A:** Order status updates live to `PICKED_UP` and green **Picked up** banner appears; Group status updates live to `CLOSED`.
6. **Second scan attempt (Tab C):**
   - Paste the exact same token again and click **Verify & Pick Up**.
   - **Expected in Tab C:** Red error banner showing `Pickup token already used` (`409 TOKEN_USED`).
