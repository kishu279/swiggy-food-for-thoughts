# P6 Manual Verification Walkthrough (Failure Prevention & Redirect)

## 1. Prerequisites & Environment

Ensure Postgres and Redis are running and `.env` has `DEMO_CONTROLS=true` (and `AI_REDIRECT_ENABLED=false` for deterministic template messages):

```bash
docker compose up -d
pnpm --filter @campus-drop/api db:migrate
pnpm --filter @campus-drop/api db:seed
```

In two terminals, start the API and Web servers:

```bash
# Terminal 1 (API with DEMO_CONTROLS=true in .env)
DEMO_CONTROLS=true pnpm --filter @campus-drop/api dev

# Terminal 2 (Web)
pnpm --filter @campus-drop/web dev
```

Open `http://localhost:5173`.

## 2. Two-Student Risk & Redirect Scenario

1. **Log in as Student 1 (`student-1`):**
   - On `/orders`, place an order at **Main Gate Hub (`hub-gate`)** in a slot (e.g. `12:00 - 12:30`), leaving **Group opt-in** checked.
   - Note the order ID (e.g. `ord-...`) and verify that **Hostel Block A Lobby (`hub-hostel`)** has available capacity in the same/overlapping window.
2. **Log in as Student 2 (`student-2`, or in a second browser window):**
   - Place a second order at **Main Gate Hub (`hub-gate`)** in the same slot. Both orders share a `Group`.
3. **Dispatch & Rider Arrival at Hub A:**
   - Assign `rider-1` to Student 1's slot via the hub dispatch endpoint (there is no dispatch button in `/rider` or `/hub` yet; replace `<SLOT_ID>` with e.g. `hub-gate-s1`):
     ```bash
     curl -s -c /tmp/hub.cookies -X POST http://localhost:3000/auth/demo \
       -H 'Content-Type: application/json' -d '{"role":"hub"}'
     curl -s -b /tmp/hub.cookies -X POST http://localhost:3000/dispatch/slots/<SLOT_ID>/assign \
       -H 'Content-Type: application/json' -d '{"riderId":"rider-1"}'
     ```
   - Log in as **Rider (`rider-1`)** on `/rider` and click **Arrived at hub** so both orders move from `ASSIGNED` to `AT_HUB`.
4. **Hub Marks Orders Ready:**
   - Log in as **Hub (`hub-staff-1`)** on `/hub`.
   - Click **Mark ready** on both orders (`AT_HUB -> READY`).
   - On Student 1's `/orders/:id` page, confirm the QR token is visible.
5. **Trigger Risk Warning & Redirect (via Demo Controls on `/hub`):**
   - On `/hub`, locate the **Demo Controls** card (visible when `GET /health` reports `demoControls: true`).
   - Click **Advance 10 min** (`POST /demo/clock/advance`) until the simulated clock approaches the end of `holdUntil` (so the risk score crosses `T_WARN = 0.45` but is below `T_REDIRECT = 0.70`), then click **Run risk tick** (`POST /demo/risk/tick`).
   - **Expected on Student 1's `/orders/:id`:** A `.notice` warning banner (`risk.redirect` with `action: "EXTEND_HOLD"` or `"NOTIFY_GROUP_MEMBER"`) appears without refreshing.
   - Click **Advance 10 min** again so the risk score reaches `>= 0.70` (while `now <= holdUntil`), then click **Run risk tick**.
   - **Expected on Student 1's `/orders/:id`:**
     - A `.notice` redirect banner appears with the new hub (`Hostel Block A Lobby`) and message.
     - The order status updates live to `REDIRECTED`, showing the new `hubId`, `slotId`, and `groupId`.
     - The old QR token is no longer valid (attempting to scan it on `/hub` returns `409 ORDER_NOT_READY`).
6. **Complete Pickup at Target Hub B:**
   - On `/hub`, confirm the redirected order appears with a `REDIRECTED` badge and `"Awaiting rider arrival"`.
   - On `/rider`, click **Arrived at hub** so the redirected order moves `REDIRECTED -> AT_HUB`.
   - On `/hub`, click **Mark ready** (`AT_HUB -> READY`).
   - On Student 1's `/orders/:id`, copy the newly issued QR token, paste it into `/hub`'s **Verify & Pick Up** form, and submit.
   - **Expected:** `"Picked up: <orderId>"`, and Student 1's `/orders/:id` updates live to `PICKED_UP`.

## 3. Optional Local LLM Draft Test (`AI_REDIRECT_ENABLED=true`)

To test OpenAI-compatible message drafting against a local server (e.g. Ollama / LM Studio / vLLM):

```bash
AI_REDIRECT_ENABLED=true \
AI_BASE_URL=http://localhost:11434/v1 \
AI_MODEL=llama3.2 \
AI_API_KEY=local-dev-key \
DEMO_CONTROLS=true \
pnpm --filter @campus-drop/api dev
```

- When `AI_REDIRECT_ENABLED=true`, `apps/api/src/risk/llm.ts` sends a single chat-completions request (`timeout: 2500ms`) and validates the JSON response against `RedirectSuggestionSchema` (rejecting any URLs or unknown actions).
- If the local model is unreachable, times out, or returns invalid JSON, the engine logs a warning (with `AI_API_KEY` and `authorization` redacted) and falls back cleanly to the deterministic template message.
