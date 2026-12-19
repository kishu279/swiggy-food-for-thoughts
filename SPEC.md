# Campus Drop — Functional & Operational Specification (`SPEC.md`)

This specification defines **what** each part of Campus Drop does, **when** each step runs in the lifecycle, and the **exact contracts** enforced across the codebase (`packages/shared`, `apps/api`, `apps/web`, and Vercel deployment).

> Detailed low-level schemas and error tables live in [docs/01-architecture.md](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/docs/01-architecture.md). This document focuses on end-to-end behavior, triggers, sequencing, and operational rules.

---

## 1. Bounded Scope (Four Core Features)

1. **F1 — Campus Hub Pickup Point:** Students place hub orders from a demo restaurant catalog into a campus hub instead of door-step delivery, verified at pickup with a single-use HMAC-signed QR pass.
2. **F2 — Shared Group Live Tracking:** All orders sharing `(hubId, slotId)` automatically join one `Group`, derive shared group status, and receive real-time updates over Socket.IO (or 5 s polling fallback).
3. **F3 — Capacity-Capped Delivery Window:** Each hub offers fixed meal-time `Slot` windows enforced atomically via Redis counters (`INCR` + floor-at-zero Lua `DECR`) with startup/maintenance reconciliation from Postgres.
4. **F4 — Deterministic Failure-Prevention & Redirect Engine:** Ready orders approaching or past risk thresholds trigger deterministic actions (`EXTEND_HOLD`, `NOTIFY_GROUP_MEMBER`, `MOVE_TO_NEAREST_HUB`, or `FAILED_PICKUP` past `holdUntil`), with optional LLM message phrasing behind `AI_REDIRECT_ENABLED`.

**Out of scope / Non-goals:** real payment processing (orders show `"Pay at pickup (demo)"`), real Swiggy production calls (`SWIGGY_ADAPTER=mock`; `mcp` throws `501 NOT_SUPPORTED`), `"DOOR"` pickup mode (returns `400 PICKUP_MODE_UNSUPPORTED`), `restaurant`/`admin` portals, and full identity/OAuth auth.

---

## 2. Actors, Roles & Access Controls

| Role / Caller | Authentication Mechanism | What They Can Do | Restrictions |
|---|---|---|---|
| **Student** | `POST /auth/demo` (`{ role: "student", studentId? }`) setting signed `HttpOnly; SameSite=Lax` cookie `cd_session` (`Secure` in `NODE_ENV=production`) | Browse hubs, slots, restaurants; place/cancel own orders; opt into group; track own order & anonymous group summary; view QR pass when `READY`; submit 1 feedback per `PICKED_UP` order; view aggregated `/metrics` | Cannot view or cancel another student's order (`404 ORDER_NOT_FOUND`); cannot view other students' IDs/order IDs in `GET /groups/:id`; cannot call `/dispatch/*`, `/rider/*`, or `/hub/*` (`403 FORBIDDEN`) |
| **Rider** | `POST /auth/demo` (`{ role: "rider", riderId, staffCode? }`); `staffCode` required & checked with `crypto.timingSafeEqual` whenever `DEMO_STAFF_CODE` is configured (required when `DEPLOY_TARGET=vercel`) | View groups containing orders assigned to `riderId` (`GET /rider/groups`); mark assigned/redirected orders arrived (`POST /rider/groups/:id/arrive`); view `/metrics` | Can only transition orders whose `riderId` matches caller session |
| **Hub Staff** | `POST /auth/demo` (`{ role: "hub", staffCode? }`); `staffCode` required when `DEMO_STAFF_CODE` is set | Dispatch slot batches to a rider (`POST /dispatch/.../assign`); list `AT_HUB`/`READY` orders (`GET /hub/orders`); mark orders ready & issue QR (`POST /hub/orders/:id/ready`); scan QR tokens (`POST /hub/scan`); view `/metrics`; advance demo clock / trigger risk tick when `DEMO_CONTROLS=true` | No UI hub creation; requires valid staff code in deployed mode |
| **Maintenance / Cron** | `Authorization: Bearer <INTERNAL_TOKEN>` checked via `crypto.timingSafeEqual` | `POST /internal/maintenance`, `POST /internal/risk-tick`, and `POST /internal/demo-reset` (only if `DEMO_RESET_ENABLED=true`) | Missing/wrong token returns `401` with no detail; `INTERNAL_TOKEN` is redacted from Pino logs |

---

## 3. State Machine & Data Invariants

### 3.1 `OrderStatus` Transitions (`packages/shared/src/state-machine.ts`)

Every status change passes through `transition(order, event)` and `applyTransition()` inside a DB transaction (`UPDATE ... WHERE id = $1 AND status = $from` CAS guard; count `0` throws `409 ILLEGAL_TRANSITION`):

```text
CREATED       --confirm-->     CONFIRMED
CONFIRMED     --assign-->      ASSIGNED
ASSIGNED      --arrive_hub-->  AT_HUB
AT_HUB        --mark_ready-->  READY
READY         --pickup-->      PICKED_UP       (terminal)
READY         --redirect-->    REDIRECTED      (updates hub/slot/group/holdUntil)
READY         --flag_failed--> FAILED_PICKUP   (only when now > holdUntil)
FAILED_PICKUP --redirect-->    REDIRECTED      (late rescue)
REDIRECTED    --arrive_hub-->  AT_HUB
CREATED|CONFIRMED|ASSIGNED --cancel--> CANCELLED (terminal)
```

- **Capacity-holding statuses (`CAPACITY_STATUSES`):** every status **except** `CANCELLED`.
- **`Order.holdUntil`:** initialized at creation to `slot.endsAt + HOLD_MINUTES` (default `15` min); extendable up to `slot.endsAt + MAX_HOLD_MINUTES` (default `30` min).

### 3.2 `GroupStatus` Derivation (`packages/shared/src/groups.ts`)

Recomputed inside `applyTransition`'s transaction while holding a row lock (`SELECT ... FOR UPDATE`) on the `Group` row:
1. **`CLOSED`** if the group has members and **every** member order is terminal (`PICKED_UP`, `CANCELLED`, or `FAILED_PICKUP`).
2. **`AT_HUB`** if any non-terminal member is `AT_HUB` or `READY`.
3. **`ASSIGNED`** if any non-terminal member is `ASSIGNED` or `REDIRECTED`.
4. **`FORMING`** otherwise (including when empty).

`memberCount` in `GroupDto` / `group.updated` counts members whose status is **not** `CANCELLED`.

---

## 4. Detailed Functional Flows ("What" and "When")

### Flow 1 — Environment Initialization & Slot Maintenance (Pre-Traffic & Daily)
- **When it runs:**
  - **Local:** on API startup (`DEPLOY_TARGET=local`), `apps/api/src/index.ts` reconciles all Redis slot counters from Postgres; developers run `pnpm seed:demo` to populate campus/hubs/slots.
  - **Vercel (`DEPLOY_TARGET=vercel`):** serverless cold starts do **not** seed or reconcile slots. Instead, operators (or daily cron) call `POST /api/internal/maintenance` after deploy and whenever `MAINTENANCE_SLOT_DAYS` rolls forward.
- **What happens (`runMaintenance`):**
  1. Upserts `campus-1` (`CV Raman Global University (Demo)`) and 3 hubs (`hub-gate`, `hub-hostel`, `hub-library`, default `capacityPerSlot = 8`).
  2. Computes calendar dates in `Asia/Kolkata` for `today .. today + MAINTENANCE_SLOT_DAYS` (12 x 20-minute slots/hub/day: lunch `12:30–14:30` IST and dinner `19:30–21:30` IST) with idempotent `skipDuplicates` insert.
  3. Sets every `slot:{id}:booked` key in Redis to the exact Postgres `COUNT(*)` of `CAPACITY_STATUSES` orders for that slot.

### Flow 2 — Student Order Creation (F1 + F2 + F3)
- **When:** Student submits **Confirm order** on `/student/new` (`POST /orders`).
- **Strict sequence:**
  1. Validate request with Zod (`CreateOrderInputSchema`). Only `pickupMode: "HUB"` is accepted (`"DOOR"` throws `400 PICKUP_MODE_UNSUPPORTED`). If `items` are provided, `restaurantId` is required, `qty` is `1..10` (max `8` distinct items, `20` total), unknown fields (like client prices) are rejected (`400 VALIDATION_ERROR`), and totals are computed strictly from `SwiggyPort.getRestaurant` server-side.
  2. Load `Hub` (`404 HUB_NOT_FOUND`) and `Slot` (`404 SLOT_NOT_FOUND`), verifying `slot.hubId === hub.id` (`400 SLOT_HUB_MISMATCH`).
  3. **Capacity check in Redis:** `SET slot:{id}:booked <dbCount> NX` (if absent), then `n = INCR slot:{id}:booked`.
     - If `n > slot.capacity`, immediately run floor-at-zero Lua `decrSlotCounter` and throw `409 SLOT_FULL`.
     - If Redis is unreachable, fail closed with `503 REDIS_UNAVAILABLE`.
  4. Call `SwiggyPort.placeOrder(...)` (returns deterministic mock ref or injected failure).
  5. **Single Postgres transaction:**
     - Insert `Order` via `transition("CREATED", "confirm")` -> `CONFIRMED`, storing immutable `itemsSnapshot`, `totalMinor`, and `holdUntil = slot.endsAt + HOLD_MINUTES`.
     - Upsert `Group` (`INSERT ... ON CONFLICT (hubId, slotId) DO NOTHING`) and insert `GroupMember` (`optedIn: false`).
     - Recompute `Group.status` if the group is not `FORMING`, write `MetricEvent` `order_created` (`dedupeKey: order_created:{id}`) and `slot_booked` (`dedupeKey: slot_booked:{id}`).
  6. **Compensation on failure:** If Swiggy fails or the DB transaction rolls back after `INCR`, run floor-at-zero Lua `decrSlotCounter` once (logging & recording `counter_compensation_failed` on Lua error without masking the original error).
  7. After DB commit, publish `order.status` and `group.updated` events (flushed via Redis `PING`, <= `500 ms` timeout; emit failures never roll back DB).

### Flow 3 — Student Cancellation
- **When:** Student clicks cancel on an eligible order (`POST /orders/:id/cancel`).
- **Legal states:** `CREATED`, `CONFIRMED`, or `ASSIGNED` only (any later state or repeat cancel throws `409 ILLEGAL_TRANSITION`).
- **What happens:** Caller ownership verified (`404 ORDER_NOT_FOUND` otherwise) -> `applyTransition(cancel)` in DB TX + `Group.status` lock/re-derive -> floor-at-zero Redis `DECR slot:{id}:booked` -> emit `order.status` & `group.updated`.

### Flow 4 — Batch Dispatch & Rider Arrival at Hub
- **Step 1 — Hub dispatches a slot (`POST /dispatch/slots/:slotId/assign`, role `hub`):**
  - **When:** Hub staff assigns a `riderId` to a pickup slot.
  - **What happens:** Loads all `CONFIRMED` orders in `slotId` (idempotent if `0`), sets `riderId`, runs `applyTransition(assign)` (`CONFIRMED -> ASSIGNED`), re-derives affected groups to `ASSIGNED`, and emits `order.status` + `group.updated`.
- **Step 2 — Rider arrives at hub (`POST /rider/groups/:id/arrive`, role `rider`):**
  - **When:** Assigned rider clicks **Arrived at hub** on `/rider`.
  - **What happens:** Finds all member orders in group `:id` belonging to caller's `riderId` with status `ASSIGNED` or `REDIRECTED`, sets `Group.firstAtHubAt` (if null) from injected `Clock`, transitions each to `AT_HUB` via `applyTransition(arrive_hub)`, updates group status to `AT_HUB`, and emits updates (idempotent).

### Flow 5 — Hub Preparation & Single-Use QR Pickup (F1)
- **Step 1 — Hub marks order ready (`POST /hub/orders/:id/ready`, role `hub`):**
  - **When:** Rider has arrived (`status === "AT_HUB"`, else `409 ILLEGAL_TRANSITION`) and hub staff confirms the parcel on `/hub`.
  - **What happens (single transaction):**
    - `applyTransition(mark_ready)` -> `READY`, sets `Order.readyAt = now`.
    - Issues/upserts `PickupToken` (`nonce = 16 random hex bytes`, `expiresAt = slot.endsAt + QR_GRACE_MINUTES`); if an unused token already existed, its nonce is rotated so the old QR becomes `TOKEN_INVALID`; if `usedAt` is already set, throws `409 TOKEN_USED`.
    - Writes `MetricEvent` `rider_wait_seconds` (`dedupeKey: rider_wait:{groupId}`) once per group (`now - firstAtHubAt` in seconds).
- **Step 2 — Student fetches & displays QR (`GET /orders/:id/qr`, role `student`):**
  - **When:** Student is on `/student/orders/:id` while status is `READY`.
  - **What happens:** Ownership check -> requires `READY` (`409 ORDER_NOT_READY`) and `now <= expiresAt` (`410 TOKEN_EXPIRED`) -> derives signed token `base64url(orderId "." nonce "." expUnix) "." base64url(HMAC_SHA256(QR_SECRET, firstPart))` on demand (never stored in DB or logged).
- **Step 3 — Hub scans & completes handoff (`POST /hub/scan`, role `hub`):**
  - **When:** Hub scans or pastes the QR token string at pickup.
  - **What happens (single transaction):**
    1. Strictly parse token and verify HMAC using `crypto.timingSafeEqual` after length check (`400 TOKEN_INVALID` on malformed/tampered input) -> check `now <= exp` (`410 TOKEN_EXPIRED`).
    2. Lock order/token (`SELECT ... FOR UPDATE`), verify `order.status === "READY"` (`409 ORDER_NOT_READY` without burning token).
    3. Atomic single-use claim: `UPDATE "PickupToken" SET "usedAt" = $now WHERE "orderId" = $1 AND "usedAt" IS NULL AND "nonce" = $2` — 0 affected rows distinguishes `409 TOKEN_USED` vs `400 TOKEN_INVALID`.
    4. `applyTransition(pickup)` -> `PICKED_UP`, sets `Order.pickedUpAt`, derives `Group.status`, writes `pickup_success`, `door_equivalent_stop`, and (if order has a `Redirect` row) `redirect_saved`.

### Flow 6 — Failure-Prevention & Redirect Engine (F4)
- **When `runRiskTick(deps, now)` executes:**
  - `RISK_TICK_MODE=interval` (`local` default): background `setInterval(RISK_JOB_INTERVAL_MS)` in `apps/api/src/index.ts`.
  - `RISK_TICK_MODE=lazy` (`vercel` default): opportunistically triggered *after* HTTP response on authenticated `GET /hub/orders` and `GET /rider/groups` (`scheduleLazyTickAfterResponse`), Redis-gated with `SET risk:tick:lazy:gate 1 NX PX <RISK_JOB_INTERVAL_MS>` and `waitUntil` (2 s timeout fallback), swallowing tick errors so reads still return `200`.
  - `RISK_TICK_MODE=off`: tick never runs.
  - Manual/scheduled triggers: `POST /internal/risk-tick` (Bearer token) or `POST /demo/risk/tick` (hub, when `DEMO_CONTROLS=true`).
- **How a tick works (`risk:tick:lock` Redis NX PX lock prevents overlap):**
  - **Pass 1 (Hold expiry):** Every `READY` order with `now > order.holdUntil` transitions via `flag_failed` -> `FAILED_PICKUP` and writes `failed_pickup`.
  - **Pass 2 (Risk scoring, skipped when `scoring: false`):** For each remaining `READY` order, `scoreRisk` (`apps/api/src/risk/score.ts`) computes:
    - `latenessMinutes = max(0, now - max(readyAt, slot.startsAt))`
    - `noShowRate = priorOrders >= MIN_HISTORY (3) ? priorFailedPickups / priorOrders : 0`
    - `congestionNorm = slotBooked / slotCapacity`
    - `risk = clamp01(0.55 * clamp01(lateness/30) + 0.25 * noShowRate + 0.20 * congestionNorm)`
  - **Action rules (`chooseAction`, defaults `T_WARN = 0.35`, `T_REDIRECT = 0.65`, cooldown `10` min):**
    - `risk < T_WARN` -> `NO_ACTION` (no `RiskEvent` written).
    - `T_WARN <= risk < T_REDIRECT` -> `NOTIFY_GROUP_MEMBER` if a groupmate is `optedIn=true` and `PICKED_UP`; else `EXTEND_HOLD` (`+10` min, capped at `slot.endsAt + MAX_HOLD_MINUTES`).
    - `risk >= T_REDIRECT` -> `MOVE_TO_NEAREST_HUB` if another hub has a slot ending after `now` and starting `<= now + 30` min with available Redis capacity (ordered by Haversine distance, up to 3 candidates tried); else falls back to `EXTEND_HOLD` (below cap) or `NO_ACTION`.
  - **`redirectOrder()` execution:** Reserves target Redis counter -> single DB transaction locks both `Group` rows in ascending `id` order (`FOR UPDATE`), transitions `READY -> REDIRECTED` (or `FAILED_PICKUP -> REDIRECTED`), moves `Order` (`hubId`, `slotId`, `groupId`, new `holdUntil`) + `GroupMember`, writes `Redirect` + `RiskEvent`, re-derives both group statuses -> releases source Redis counter after commit (or compensates target counter on rollback/CAS conflict). Old QR token immediately rejects with `409 ORDER_NOT_READY`; target hub marking it `READY` again mints a new token valid for the target slot.
  - **Optional AI message phrasing:** Only `apps/api/src/risk/llm.ts` may call a chat-completions endpoint (`AI_REDIRECT_ENABLED=true`), passing only `{ action, riskBand, latenessBucket, targetHubName }` (zero PII/IDs), strictly Zod-validated (`{ message <= 160, tone }`) with deterministic template fallback on timeout/error/disabled flag.

### Flow 7 — Realtime Fan-Out & Polling Fallback
- Every server emits `order.status`, `group.updated`, and `risk.redirect` after DB commit through `EventBus` (`@socket.io/redis-adapter` + ordered Redis `PING` flush `<= 500 ms`).
- Web clients (`apps/web/src/lib/socket.ts` & `realtime-mode.ts`) connect using `transports: ["websocket"]` on `VITE_SOCKET_PATH` (`/socket.io` locally, `/api/socket.io` on Vercel).
- Under `VITE_REALTIME=auto`: if the initial WebSocket connect exceeds `5 s` or fails `3` times, the client switches to `polling` (`~5 s` jittered refetch, badge `"Live (updates every 5 s)"`) while continuing reconnect backoff capped at `30 s`. `VITE_REALTIME=ws` stays socket-only; `VITE_REALTIME=poll` disables WebSockets completely.

### Flow 8 — Feedback & Metrics
- **When:** After an order reaches `PICKED_UP`, the student may submit `POST /feedback` (`rating: 1..5`, optional `tag`, optional `note <= 280` chars; `409 FEEDBACK_NOT_ALLOWED` before pickup, `409 FEEDBACK_EXISTS` on duplicate/race).
- **`GET /metrics/summary`:** Any authenticated role can inspect aggregated counts, `pickupSuccessRate`, `redirectSaved`, `avgRiderWaitSeconds`, `doorEquivalentStops`, and feedback breakdowns over optional `from`/`to` ISO timestamps without exposing PII (`studentId`, `orderId`, or `note`).

---

## 5. Web Application Routes (`apps/web/src/App.tsx`)

| Route | Allowed Roles | Function |
|---|---|---|
| `/login` | Public | Role selector (`student`, `rider`, `hub`), student/rider ID input, optional `DEMO_STAFF_CODE` field when server reports `staffCodeRequired` |
| `/student` | `student` | Student landing dashboard & quick CTA |
| `/student/new` | `student` | Hub picker, live slot capacity meter, demo restaurant/menu cart builder, review & `Confirm order` |
| `/student/orders` | `student` | Caller's order history (`GET /orders`) |
| `/student/orders/:id` | `student` | Live stepper, group opt-in/status card, countdown ring + QR pass (`READY`), redirect banner, cancel button, post-pickup feedback sheet |
| `/rider` | `rider` | Rider groups list & `Arrived at hub` trigger |
| `/hub` | `hub` | Dispatch assignment, `Mark ready`, QR token scan box, demo clock/risk controls |
| `/metrics` | `student`, `rider`, `hub` | Live metrics summary table with `from`/`to` filter & manual refresh |

*(Legacy routes `/orders` and `/orders/:id` redirect to `/student/orders` and `/student/orders/:id`; unknown routes render `NotFoundPage`.)*

---

## 6. Operational Guardrails & Boundaries

- **Config:** `apps/api/src/config.ts` is the sole runtime `process.env` reader (enforced by ESLint). When `NODE_ENV=production`, startup refuses placeholder secrets, secrets below min length (`COOKIE_SECRET`/`QR_SECRET`/`INTERNAL_TOKEN >= 32`, `DEMO_STAFF_CODE >= 8`), reused secret values across keys, or `DEPLOY_TARGET=vercel` without `INTERNAL_TOKEN`/`DEMO_STAFF_CODE`.
- **Rate Limits (`DEPLOY_TARGET=vercel` or `NODE_ENV=production`):** Redis fixed-window limits behind Express `trust proxy` — `10/min` (`POST /auth/demo`), `20/min` (`POST /orders`), `60/min` (`POST /hub/scan`) returning `429 RATE_LIMITED` + `Retry-After`; `/health` is exempt; fails open if Redis is down; JSON request bodies capped at `100kb` (`413`).
- **Logging:** Pino logs redact `req.headers.cookie`, `req.headers.authorization`, `token`, `internalToken`, `staffCode`, `apiKey`, and `note`.
- **Deployment Target:** Same-origin Vercel layout configured in [vercel.json](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/vercel.json) (`/` static SPA + `/api/(.*)` rewritten with `?__path=$1` into `api/index.mjs`, restored via [vercel-url.ts](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/apps/api/src/vercel-url.ts) before Socket.IO/Express).
