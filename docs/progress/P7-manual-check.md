# P7 Manual Verification Walkthrough (Feedback & Metrics)

## 1. Prerequisites & Environment

Start Postgres/Redis and initialize the migrated database with seed data:

```bash
docker compose up -d
pnpm --filter @campus-drop/api db:migrate
pnpm --filter @campus-drop/api db:seed
```

Start the API (with `DEMO_CONTROLS=true`) and Web dev servers in separate terminals:

```bash
# Terminal 1
DEMO_CONTROLS=true pnpm --filter @campus-drop/api dev

# Terminal 2
pnpm --filter @campus-drop/web dev
```

Open `http://localhost:5173`.

## 2. Full Order -> Feedback -> Metrics Flow + Duplicate 409 Check

1. **Order to `PICKED_UP`:**
   - Log in as **Student (`student-1`)** on `/`, open `/orders`, place a `HUB` order at `hub-gate` (`12:00 - 12:30`), and keep `/orders/<orderId>` open.
   - Log in as **Hub** (in a second tab/window or switch session temporarily), run `POST /dispatch/slots/<slotId>/assign` (or assign via Rider flow), log in as **Rider (`rider-1`)** on `/rider` -> click **Arrived at hub**.
   - As **Hub** on `/hub`, click **Mark ready** on the order.
   - Back as **Student** on `/orders/<orderId>`, copy the **Signed Pickup Token**, paste it into `/hub`'s **Verify & Pick Up** form as **Hub**, and submit.
   - Confirm `/orders/<orderId>` updates live to `PICKED_UP` (`"Picked up"` banner).
2. **Submit Feedback & Observe `/metrics`:**
   - On `/orders/<orderId>`, locate **Rate Pickup Experience**:
     - Select rating `5`, optional tag `ON_TIME`, and type a short note (verify the `X/280` counter updates live).
     - Click **Submit feedback** and verify `"Thank you for your feedback! Rating: 5/5 • ON_TIME"` appears along with your plain-text note.
   - Open `/metrics` (from the top navigation bar):
     - Confirm `counts.order_created`, `counts.slot_booked`, `counts.pickup_success`, `counts.door_equivalent_stop`, and `counts.rider_wait_seconds` incremented, `avgRiderWaitSeconds` is populated, `pickupSuccessRate` is shown, and `feedback.count`, `feedback.average`, `Rating 5`, and `Tag: ON_TIME` reflect your submission (with zero notes/orderIds/studentIds anywhere in `/metrics`).
     - Test the `From` / `To` filter + **Apply filter** + **Refresh** buttons.
3. **Trigger Duplicate `409 FEEDBACK_EXISTS`:**
   - Reload `/orders/<orderId>` as `student-1` (so the feedback form renders again on the `PICKED_UP` order) and submit feedback a second time (or send a second `POST /feedback` for the same `orderId`).
   - Confirm the error banner renders clearly: `FEEDBACK_EXISTS: Feedback already submitted for order "<orderId>"`.

## 3. Redirect Scenario -> `redirect_saved` Increment

1. As `student-1` (and optionally `student-2` in the same slot), create an order at `hub-gate` (while `hub-hostel` has free capacity), dispatch, arrive at hub (`AT_HUB`), and mark ready (`READY`).
2. On `/hub`, use **Demo Controls**: click **Advance 10 min** until `risk >= 0.70` (before `holdUntil` expires) and click **Run risk tick** so the order redirects to `hub-hostel` (`status: REDIRECTED`).
3. Verify `/metrics` BEFORE pickup at the new hub: `redirectSaved` has **not** incremented yet (`redirect_saved` fires only when a redirected order completes `PICKED_UP`).
4. Complete arrival (`REDIRECTED -> AT_HUB`), **Mark ready** (`AT_HUB -> READY`), and scan the new QR token at `/hub` (`READY -> PICKED_UP`).
5. Click **Refresh** on `/metrics` and confirm `Redirects Saved` (`counts.redirect_saved`) incremented by `1`!
