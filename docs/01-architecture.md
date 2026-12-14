# 01 — Architecture and Contracts

These are the contracts the agent must not deviate from. If one must change, stop and ask (see `AGENTS.md` §8), then update this file in the same commit as the code.

## 1. Repo layout

```
campus-drop/
  AGENTS.md
  .nvmrc  .npmrc  pnpm-workspace.yaml  package.json  pnpm-lock.yaml
  docker-compose.yml               # postgres + redis only
  scripts/
    check-pins.mjs                 # fails on ^ ~ * latest next
    impact.ts                      # reproduces docs/05 numbers
    simulate.ts                    # seeded scenario runner
  docs/                            # 01..05 + backlog.md
  packages/shared/src/
    schemas/                       # zod: orders, slots, groups, events, risk
    state-machine.ts               # transition table + transition()
    events.ts                      # socket event names and payload schemas
    errors.ts                      # DomainError + codes
  apps/api/src/
    config.ts  clock.ts  rng.ts  logger.ts
    http/                          # routes, middleware, error mapper
    domain/                        # orders, slots, groups, dispatch (pure where possible)
    risk/                          # score.ts, actions.ts, llm.ts, job.ts
    qr/                            # token.ts
    swiggy/                        # port.ts, mock.ts, mcp.ts
    realtime/                      # socket server, rooms
    db/                            # prisma client (client.ts), repositories
  apps/api/prisma.config.ts        # Prisma 7 CLI config
  apps/api/prisma/schema.prisma  seed.ts
  apps/web/src/
    routes/                        # student, rider, hub
    lib/                           # api client, socket client (types from shared)
```

## 2. Data model (Postgres, Prisma)

| Table | Key fields | Notes |
|---|---|---|
| `Campus` | id, name | One row in seed |
| `Hub` | id, campusId, name, lat, lng, capacityPerSlot | Gate, hostel lobby, library |
| `Slot` | id, hubId, startsAt, endsAt, capacity | Capacity is the hard cap for F3 |
| `Order` | id, studentId, hubId, slotId, groupId?, riderId?, pickupMode, status, swiggyOrderRef, restaurantId?, itemsSnapshot?, totalMinor?, holdUntil, createdAt, readyAt?, pickedUpAt? | `status` only changes via `transition()`; `holdUntil` defaults to `slot.endsAt + HOLD_MINUTES` |
| `Group` | id, hubId, slotId, status, firstAtHubAt? | Unique on `(hubId, slotId)`; `status`: `FORMING\|ASSIGNED\|AT_HUB\|CLOSED` |
| `GroupMember` | groupId, orderId, optedIn | Unique on `orderId`; `optedIn` boolean default `false` |
| `PickupToken` | id, orderId, nonce, expiresAt, usedAt? | Unique on `orderId`; single use |
| `RiskEvent` | id, orderId, score, factors(json), action, at | Audit trail for F4 |
| `Redirect` | id, orderId, fromHubId, fromSlotId, toHubId, toSlotId, action, at | Redirect audit trail and target assignment |
| `Feedback` | id, orderId, rating(1-5), tag?, note?, at | One per order |
| `MetricEvent` | id, type, orderId?, valueNum?, dedupeKey?, at | Feeds the impact model; written only via `domain/metrics.ts` `recordMetric` |

Indexes required: `Order(slotId)`, `Order(groupId)`, `Order(status, slotId)`, `PickupToken(orderId)`, `Feedback(at)`, `MetricEvent(type, at)`, `MetricEvent(dedupeKey)` (unique).

## 3. Order state machine (single source of truth)

```
CREATED  --confirm-->      CONFIRMED
CONFIRMED --assign-->      ASSIGNED
ASSIGNED --arrive_hub-->   AT_HUB
AT_HUB   --mark_ready-->   READY
READY    --pickup-->       PICKED_UP        (terminal)
READY    --redirect-->     REDIRECTED       (non-terminal; updates hubId/slotId, joins target group, consumes target slot capacity via §6, writes Redirect)
READY    --flag_failed-->  FAILED_PICKUP    (terminal unless rescued via redirect; fires only when now > holdUntil with no pickup)
FAILED_PICKUP --redirect-> REDIRECTED       (late rescue; same redirect semantics as READY --redirect--> REDIRECTED)
REDIRECTED --arrive_hub--> AT_HUB
CREATED|CONFIRMED|ASSIGNED --cancel--> CANCELLED (terminal)
```

- Defined as a `const` table in `packages/shared/src/state-machine.ts`.
- `transition(order, event, ctx)` returns the new status or throws `DomainError('ILLEGAL_TRANSITION')`.
- Every legal and every illegal pair is covered by a test (see test ID `U-SM-*`).
- Each successful transition writes a `MetricEvent` and emits `order.status`.

## 4. HTTP API surface

| Method + path | Role | Purpose | Success | Errors |
|---|---|---|---|---|
| `POST /auth/demo` | any | Set role cookie | 204 | 400 |
| `POST /auth/logout` | any | Clear session cookie | 204 | |
| `GET /health` | any | Health & `demoControls` flag | 200 | |
| `GET /restaurants` | student\|rider\|hub | List demo restaurant catalog | 200 | |
| `GET /hubs` | student | List hubs | 200 | |
| `GET /slots?hubId=` | student\|rider\|hub | Slots with booked and remaining capacity | 200 | 400, 404 |
| `POST /orders` | student | Create order (hub, slot, pickupMode) | 201 | 409 `SLOT_FULL`, 400 |
| `GET /orders` | student | List caller's own orders (including `groupId`) | 200 | |
| `POST /orders/:id/cancel` | student | Cancel own order (`CREATED\|CONFIRMED\|ASSIGNED`) | 200 | 404, 409 `ILLEGAL_TRANSITION` |
| `GET /orders/:id` | student | Order detail | 200 | 404 |
| `POST /groups/:id/join` | student | Join/confirm group membership | 200 | 404, 409 |
| `GET /groups/:id` | student | Group state and members count | 200 | 404 |
| `GET /rider/groups` | rider | List groups with caller's orders | 200 | |
| `POST /rider/groups/:id/arrive` | rider | `ASSIGNED → AT_HUB` for caller's orders in group | 200 | 404 |
| `POST /dispatch/slots/:slotId/assign` | hub | Assign `riderId` and `CONFIRMED → ASSIGNED` for slot | 200 | 400, 403, 404 |
| `GET /hub/orders` | hub | List `AT_HUB` and `READY` orders | 200 | |
| `POST /hub/orders/:id/ready` | hub | `AT_HUB → READY`, issues QR token | 200 | 404, 409 |
| `GET /orders/:id/qr` | student | Current token payload for QR render | 200 | 404, 409 `ORDER_NOT_READY`, 410 `TOKEN_EXPIRED` |
| `POST /hub/scan` | hub | Verify token and `READY → PICKED_UP` | 200 | 409 `TOKEN_USED`, 410 `TOKEN_EXPIRED`, 400 `TOKEN_INVALID` |
| `POST /feedback` | student | Rate pickup | 201 | 400, 404 `ORDER_NOT_FOUND`, 409 `FEEDBACK_NOT_ALLOWED`/`FEEDBACK_EXISTS` |
| `GET /metrics/summary` | any | Aggregated counts | 200 | 400 `VALIDATION_ERROR` |
| `POST /demo/clock/advance` | hub | Advance `OffsetClock` (`DEMO_CONTROLS=true`) | 200 | 400, 403, 404 |
| `POST /demo/risk/tick` | hub | Trigger `runRiskTick` (`DEMO_CONTROLS=true`) | 200 | 403, 404 |
| `POST /internal/maintenance` | bearer | Ensure demo hubs/slots (`Asia/Kolkata`) & reconcile counters | 200 | 401 |
| `POST /internal/risk-tick` | bearer | Run `runRiskTick` (no-op when `RISK_TICK_MODE=off`) | 200 | 401 |
| `POST /internal/demo-reset` | bearer | Truncate and reseed demo tables (`DEMO_RESET_ENABLED=true`) | 200 | 401, 404 |

All request and response bodies are zod schemas exported from `packages/shared`.
Error body is always `{ code: string, message: string }` (never a stack trace; unknown routes return 404 `NOT_FOUND`).

| `DomainError` code | HTTP |
|---|---|
| `VALIDATION_ERROR`, `PICKUP_MODE_UNSUPPORTED`, `SLOT_HUB_MISMATCH`, `INVALID_ITEMS`, `TOKEN_INVALID` | 400 |
| `UNAUTHENTICATED` | 401 |
| `FORBIDDEN` | 403 |
| `HUB_NOT_FOUND`, `SLOT_NOT_FOUND`, `ORDER_NOT_FOUND`, `RESTAURANT_NOT_FOUND`, `NOT_FOUND` | 404 |
| `ILLEGAL_TRANSITION`, `SLOT_FULL`, `TOKEN_USED`, `ORDER_NOT_READY`, `FEEDBACK_NOT_ALLOWED`, `FEEDBACK_EXISTS`, `CONFLICT` | 409 |
| `TOKEN_EXPIRED` | 410 |
| `SWIGGY_REJECTED` | 422 |
| `RATE_LIMITED` | 429 |
| `NOT_SUPPORTED` | 501 |
| `SWIGGY_UNAVAILABLE` | 502 |
| `REDIS_UNAVAILABLE` | 503 |
| `SWIGGY_TIMEOUT` | 504 |
| `INTERNAL` | 500 |

## 5. Realtime contract (Socket.io)

- Namespace `/`, auth via the demo cookie.
- Rooms: `group:{groupId}`, `order:{orderId}`, `hub:{hubId}`.
- Server → client events (payloads are zod schemas in `events.ts`):
  - `order.status` `{ orderId, status, at }`
  - `group.updated` `{ groupId, memberCount, status, etaMinutes? }`
  - `risk.redirect` `{ orderId, action, message }`
- Client → server: `room.join` `{ room }` only. Server verifies the user may join that room.
- Redis adapter is on so more than one API instance would still work.

## 6. Redis keys

| Key | Type | Meaning | Source of truth |
|---|---|---|---|
| `slot:{slotId}:booked` | integer | Booked count for capacity enforcement | Rebuilt from `Order` on boot |
| `group:{groupId}:state` | hash | Cached tracking snapshot | Rebuilt from DB |
| `risk:lastrun` | string | Timestamp of last scorer run | Ephemeral |

**Slot booking algorithm (must be exactly this):**
1. `ensureCounter(slot)`: `SET slot:{id}:booked <dbCount> NX` seeded from DB count of `CAPACITY_STATUSES` (every status except `CANCELLED`)
2. `n = INCR slot:{id}:booked`
3. If `n > slot.capacity` → `DECR` (via floor-at-zero Lua), throw `SLOT_FULL`
4. `SwiggyPort.placeOrder` + DB transaction (`Order` + `MetricEvent`); on any failure after `INCR` → `DECR` (floor-at-zero Lua) and rethrow
5. On `cancel`, `DECR` via floor-at-zero Lua (never below 0). Redis unavailable fails closed with `REDIS_UNAVAILABLE` (503).

## 7. QR pickup token spec

- Format: `base64url(orderId "." nonce "." expUnix) "." base64url(HMAC_SHA256(secret, firstPart))`
- `nonce`: 16 random bytes (hex). `exp`: slot end plus `QR_GRACE_MINUTES` (config).
- Verify: parse → constant-time compare of MAC (`crypto.timingSafeEqual`) → check `exp` against injected `Clock` → atomic single use:
  `UPDATE "PickupToken" SET "usedAt" = now() WHERE "orderId" = $1 AND "usedAt" IS NULL AND "nonce" = $2` — if 0 rows affected, return `TOKEN_USED` or `TOKEN_INVALID`.
- The secret comes only from `config.ts`. Rotating it invalidates all tokens (acceptable for a demo).

## 8. Failure-prevention engine (F4)

### 8.1 Deterministic scorer (`risk/score.ts`, pure function)

```
risk = clamp01(
    W.lateness   * latenessNorm      // minutes past slot start / LATE_CAP_MIN
  + W.noShow     * noShowRate        // student's prior no-shows / prior orders (0 if none)
  + W.congestion * congestionNorm    // slot booked / capacity
  + W.distance   * distanceNorm      // student distance-to-hub / DIST_CAP_M, if location shared else 0
)
```

- Weights and caps live in one file `risk/params.ts`. Initial values are `ASSUMPTION` and must be **calibrated against the simulation** (see `docs/03`), not hand-tuned from intuition.
- Thresholds (evaluated on `READY` orders):
  - `risk < T_WARN` → do nothing.
  - `T_WARN <= risk < T_REDIRECT` → notify or apply `EXTEND_HOLD` (push `Order.holdUntil`, capped at `slot.endsAt + MAX_HOLD_MINUTES`).
  - `risk >= T_REDIRECT` → apply `MOVE_TO_NEAREST_HUB` via `READY --redirect--> REDIRECTED` (keeps `Order.id`, updates `hubId`/`slotId`, joins target group, consumes capacity via §6, writes `Redirect`).
- `READY --flag_failed--> FAILED_PICKUP` fires only when `now > holdUntil` with no pickup; `FAILED_PICKUP --redirect--> REDIRECTED` remains allowed as a late rescue.

### 8.2 Allowed actions (closed set)

`EXTEND_HOLD(minutes)`, `MOVE_TO_NEAREST_HUB(hubId)`, `NOTIFY_GROUP_MEMBER(orderId)`, `NO_ACTION`.
Selection is rule-based on `READY` orders: `risk < T_WARN` → `NO_ACTION`; `T_WARN <= risk < T_REDIRECT` → `NOTIFY_GROUP_MEMBER` if groupmate present at hub and opted in, else `EXTEND_HOLD`; `risk >= T_REDIRECT` → `MOVE_TO_NEAREST_HUB` when another hub has capacity; when `risk >= T_REDIRECT` and no hub has capacity → `EXTEND_HOLD` if `holdUntil` is below the cap (`slot.endsAt + MAX_HOLD_MINUTES`), otherwise `NO_ACTION`. Write a `RiskEvent` either way.

### 8.3 LLM layer (optional, flag `AI_REDIRECT_ENABLED`)

- Input: the scorer's factors and the chosen action (already decided by rules).
- Output schema: `{ message: string (<= 160 chars), tone: "neutral"|"urgent" }`.
- The model drafts wording only. It cannot change the action or the state.
- On timeout (`AI_TIMEOUT_MS`), invalid output, or flag off → use the template message.

## 9. Config (all env vars, all validated in `config.ts`)

| Var | Purpose | Example |
|---|---|---|
| `PORT` | HTTP server port | `3000` |
| `NODE_ENV` | Runtime environment | `development` |
| `LOG_LEVEL` | Pino log level | `info` |
| `DEPLOY_TARGET` | Runtime target (`local` \| `vercel`) | `local` |
| `API_BASE_PATH` | URL prefix for HTTP & Socket.IO (default `""` local, `"/api"` vercel) | `/api` |
| `RISK_TICK_MODE` | Scorer schedule mode (`interval` \| `lazy` \| `off`) | `lazy` |
| `DATABASE_URL` | Postgres | `postgresql://…` |
| `REDIS_URL` | Redis | `redis://localhost:6379` |
| `DB_POOL_MAX` | Max `pg` connections per API instance (default `5` local, `2` vercel) | `2` |
| `COOKIE_SECRET` | Demo cookie HMAC key (32+ chars) | generated |
| `WEB_ORIGIN` | Allowed CORS/Socket origin when web & API are cross-origin (optional same-origin) | `http://localhost:5173` |
| `QR_SECRET` | HMAC key (32+ chars) | generated |
| `INTERNAL_TOKEN` | Bearer token (32+ chars, required on Vercel) for `/internal/*` | generated |
| `DEMO_STAFF_CODE` | Access code (8+ chars, required on Vercel) for `rider`/`hub` demo login | chosen locally |
| `QR_GRACE_MINUTES` | Token life after slot end | `15` |
| `HOLD_MINUTES` | Default minutes past `slot.endsAt` for `Order.holdUntil` | `15` |
| `MAX_HOLD_MINUTES` | Max minutes past `slot.endsAt` for `EXTEND_HOLD` | `30` |
| `MAINTENANCE_SLOT_DAYS` | Days ahead (Asia/Kolkata) ensured by `maintenance` & `seed:demo` | `2` |
| `SWIGGY_ADAPTER` | `mock` or `mcp` | `mock` |
| `AI_REDIRECT_ENABLED` | LLM drafting flag | `false` |
| `AI_BASE_URL` | OpenAI-compatible base URL | `https://...` |
| `AI_MODEL` | LLM model identifier | `gpt-4o-mini` |
| `AI_API_KEY` | Only if AI flag on | |
| `AI_TIMEOUT_MS` | LLM call timeout | `2000` |
| `RISK_JOB_INTERVAL_MS` | Scorer cadence | `30000` |
| `DEMO_CONTROLS` | Enable `/demo/*` routes | `false` |
| `DEMO_RESET_ENABLED` | Enable `POST /internal/demo-reset` | `false` |

## 10. Non-functional targets (verify, do not assume)

| Target | Check | Pass |
|---|---|---|
| Status event fan-out | `T-RT-01` | p95 under 1000 ms for 2 clients in a group, local |
| Slot booking correctness | `T-CC-01` | Exactly `capacity` successes under N parallel requests |
| Scan verify latency | `T-QR-05` | p95 under 100 ms, local |
| Clean-clone setup | `T-DEMO-01` | 5 commands or fewer |

These are targets for a local demo environment, not production SLAs.
