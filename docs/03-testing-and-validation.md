# 03 — Testing and Validation

Two kinds of proof are required:
1. **Technical proof:** the system does what the contracts say (tests, gates).
2. **Problem proof:** the problem and the impact numbers are grounded in evidence, not invention.

## 1. Test pyramid

| Layer | Tool | Runs against | When |
|---|---|---|---|
| Unit | Vitest | Pure functions only | Every commit |
| API integration | Vitest + Supertest | Real Postgres and Redis in Docker | Every commit |
| Realtime | Vitest + socket.io-client | Real server, real Redis adapter | Every commit |
| Simulation | `scripts/simulate.ts` | Real domain code, seeded RNG | P8 onward, on demand |
| E2E | Playwright | Full stack | P9, before demo |

Rules:
- No mocks for Postgres, Redis or Socket.io. Mock only `SwiggyPort` (it is the boundary) and the LLM client.
- No `sleep` in tests. Await an event, or poll with a timeout and a clear failure message.
- Tests use the injected `Clock` and seeded RNG. A test that fails once in 20 runs is a bug, not "flaky".
- Each test has an ID from the catalog below, placed in its name: `it("T-CC-01 ...")`.

## 2. Test catalog (IDs the phases reference)

**Unit — state machine (P1)**
- `U-SM-01` every legal transition in the table returns the expected status
- `U-SM-02` every illegal (from, event) pair throws `ILLEGAL_TRANSITION`
- `U-SM-03` terminal states (`PICKED_UP`, `CANCELLED`) accept no events; `FAILED_PICKUP` accepts only `redirect`; `REDIRECTED` is non-terminal and accepts `arrive_hub`

**API — orders and hubs (P2)**
- `U-SH-01` Prisma `OrderStatus` enum values equal shared `ORDER_STATUSES` values
- `T-API-01` `POST /orders` with a valid hub and slot → 201, status `CONFIRMED`, `swiggyOrderRef` set
- `T-API-02` unknown hub → 404 `HUB_NOT_FOUND` with `{code,message}`; slot not in hub → 400 `SLOT_HUB_MISMATCH`; `DOOR` → 400 `PICKUP_MODE_UNSUPPORTED`
- `T-API-03` malformed body → 400 `VALIDATION_ERROR` with zod issue summary, no stack trace
- `T-API-04` `SwiggyPort` failure → 502 `SWIGGY_UNAVAILABLE` and zero `Order` rows (slot counter rollback activates in P3)

**Concurrency & Dispatch (P3)**
- `T-CC-01` N parallel bookings vs capacity M → exactly M successes (`201`) and N-M `409 SLOT_FULL`; Redis key == M; DB count == M
- `T-CC-02` cancel decrements the counter; double cancel returns 409 without a second decrement; forged-to-0 key stays at 0
- `T-CC-03` after forced drift (key deleted or wrong value), boot reconciliation makes the Redis counter equal the DB count
- `T-CC-04` Redis flushed mid-test → next booking re-seeds from DB and still enforces capacity
- `T-CC-05` Swiggy failure leaves counter unchanged and creates zero orders, including under 20 parallel failing requests
- `T-CC-06` Redis unreachable → `503 REDIS_UNAVAILABLE` and zero orders
- `T-CC-07` forced compensation decrement failure still rethrows original error, logs error, and writes `MetricEvent(counter_compensation_failed)`
- `T-DS-01` `planBatches()` pure grouping of `CONFIRMED` orders by `(hubId, slotId)`
- `T-DS-02` `POST /dispatch/slots/:slotId/assign` transitions `CONFIRMED → ASSIGNED`, sets `riderId`, is idempotent, returns `403` for a student

**Realtime & Groups (P4)**
- `U-GR-01` `deriveGroupStatus()` derives `FORMING`, `ASSIGNED`, `AT_HUB`, `CLOSED` deterministically from member order statuses
- `T-GR-01` auto-groups orders for same `(hubId, slotId)` and isolates different slots
- `T-GR-02` `POST /groups/:id/join` toggles opt-in and rejects non-owner student with `403 FORBIDDEN`
- `T-GR-03` group status follows dispatch (`ASSIGNED`) and cancel (`CLOSED`); `GET /orders` scopes to student
- `T-GR-04` concurrent transitions on different members of one group leave `Group.status` equal to `deriveGroupStatus(members)`
- `T-RT-01` two group clients receive the same `order.status`, p95 under 1000 ms over 50 runs
- `T-RT-02` a client outside the group receives nothing
- `T-RT-03` joining a room the user may not access is rejected
- `T-RT-04` `group.updated` fans out on second member join and dispatch

**QR & Pickup (P5)**
- `T-QR-01` valid scan → 200 and `PICKED_UP`
- `T-QR-02` second scan of the same token → 409 `TOKEN_USED`
- `T-QR-03` altered payload or MAC → 400 `TOKEN_INVALID`
- `T-QR-04` expired token (Clock advanced) → 410 `TOKEN_EXPIRED`
- `T-QR-05` verify p95 under 100 ms over 200 runs
- `T-QR-06` two simultaneous scans of one token → exactly one success
- `T-QR-07` token re-issue invalidates the old token (`TOKEN_INVALID`) and the new token works
- `T-QR-08` scan when order is no longer `READY` → 409 `ORDER_NOT_READY` and token is not burned
- `T-QR-09` logs captured during scan do not contain the token string
- `T-RD-01` rider arrive transitions only caller's orders, is idempotent, rejects student with `403`, and emits `order.status`
- `T-HB-01` hub ready requires `AT_HUB`; student `/qr` enforces `READY` and ownership (`409`/`404`)
- `T-E2E-API-01` full API happy path emits `ASSIGNED`, `AT_HUB`, `READY`, `PICKED_UP` in order and closes group

**Risk (P6)**
- `U-RK-01` `scoreRisk`: monotonic in each input; clamps to `[0, 1]`; history below `MIN_HISTORY` is ignored
- `T-RK-01` `risk < T_WARN` (on-time student, low congestion) → `NO_ACTION` and no `RiskEvent`
- `T-RK-02` `T_WARN <= risk < T_REDIRECT` (slightly late) → `EXTEND_HOLD` pushes `Order.holdUntil`, capped at `MAX_HOLD_MINUTES`; second tick inside cooldown writes nothing
- `T-RK-03` `risk >= T_REDIRECT` (very late, another hub has capacity) → `MOVE_TO_NEAREST_HUB` via `READY → REDIRECTED`, creates `Redirect`, updates `hubId`/`slotId`/`groupId`/`holdUntil`, moves `GroupMember`, updates source/target counters & groups, delivers events after commit, old token fails `409 ORDER_NOT_READY`, new token scans to `PICKED_UP`
- `T-RK-04` `T_WARN <= risk < T_REDIRECT`, groupmate present and opted in → `NOTIFY_GROUP_MEMBER` reaches groupmate's order room with no at-risk student identity; `now > holdUntil` with no pickup → `READY → FAILED_PICKUP`
- `T-RK-05` repeat no-show history raises the score vs identical case without history
- `T-RK-06` with fake `fetch`: valid JSON used; invalid JSON/over-long/URL/wrong tone/timeout/non-2xx/flag-off fall back to template; chosen action identical; no PII in request body; `AI_API_KEY` never logged
- `T-RK-07` `redirectOrder` from `FAILED_PICKUP` works at domain level (late rescue)
- `T-RK-08` `risk >= T_REDIRECT` with no capacity anywhere → `EXTEND_HOLD` (or `NO_ACTION` at cap), `RiskEvent` written, no state change, counters untouched
- `T-RK-09` 20 parallel redirect attempts into target capacity 3 → exactly 3 `REDIRECTED`; counters consistent with DB
- `T-RK-10` scan racing redirect of same order → exactly one wins with clean counter compensation
- `T-RK-11` two concurrent ticks → second skips on Redis lock
- `T-DM-01` `DEMO_CONTROLS=false` → 404; `DEMO_CONTROLS=true` restricts to `hub` and clock advance expires QR (`410`)

**Metrics & Feedback (P7)**
- `T-MT-01` after a scripted run of N orders (picked up, failed, redirected then picked up, cancelled), `pickup_success` count equals picked-up orders in the DB
- `T-MT-02` every `FAILED_PICKUP` order has exactly one `failed_pickup` event
- `T-MT-03` `door_equivalent_stop` count equals completed (`PICKED_UP`) hub-mode orders
- `T-MT-04` exactly-once under races: two simultaneous scans produce one `pickup_success`; redirect racing pickup leaves one terminal outcome and consistent metrics; replaying writes no duplicate
- `T-MT-05` summary correctness against hand-computed expectations, empty DB zeros/nulls, `from`/`to` filter, and 400 on invalid ranges
- `T-MT-06` every distinct `MetricEvent.type` in a full-flow run is in `METRIC_TYPES`, and grep verifies `recordMetric` is the only writer
- `T-MT-07` rolled-back transaction leaves zero metric rows
- `T-MT-08` `rider_wait_seconds` written once per group from `Clock` timestamps (`firstAtHubAt` to first `READY`)
- `T-FB-01` feedback happy path (`201`), invalid rating/note (`400`), non-owner (`404`), non-`PICKED_UP` (`409 FEEDBACK_NOT_ALLOWED`), duplicate (`409 FEEDBACK_EXISTS`)
- `T-FB-02` 20 parallel feedback submissions for one order yield `1x 201` and `19x 409 FEEDBACK_EXISTS` (zero `500`)
- `T-FB-03` feedback `note` never appears in captured logs or `/metrics/summary`

**UI Redesign Part 1 — Order Content, Design System & Student UX (P8U1)**
- `T-OC-01` order items server-side total, strict zod rejection of client prices, `404 RESTAURANT_NOT_FOUND`, all `400 INVALID_ITEMS` bounds, legacy itemless body compatibility, snapshot immutability on catalog edits, Swiggy failure counter/DB safety
- `T-OC-02` `GET /orders/:id` includes restaurant/items/total and `redirect` details for owner only (`404` for another student)
- `T-OC-03` student `GET /groups/:id` exposes anonymous counts and status only (zero other student/order IDs)
- `T-OC-04` `POST /auth/logout` clears cookie and rejects subsequent authenticated requests with `401`
- `U-UI-01` WCAG contrast check computed by parsing `tokens.css`: every declared text pair ≥ 4.5 and UI pair ≥ 3.0 in light & dark themes
- `U-UI-02` `friendlyMessage()` covers every `ErrorCode` in `packages/shared` with no raw codes or HTTP status numbers
- `U-UI-03` formatters (`en-IN` paise-to-rupees, campus timezone windows, countdown edge cases `<= 0`, `< 60`, `>= 3600`)
- `U-UI-04` `ORDER_STATUS_META` covers every `OrderStatus` from `@campus-drop/shared`
- `T-UI-03` Playwright: student login lands on `/student` with zero console errors and zero failed requests
- `T-UI-04` Playwright: full new-order flow creates order with items and opens `/student/orders/:id` with matching restaurant & total
- `T-UI-05` Playwright: disabled full slot + concurrent `SLOT_FULL` error refreshes slots, preserves cart items/total, and shows friendly message
- `T-UI-06` Playwright: hub slot assign updates student tracking `StatusChip` live without reload
- `T-UI-07` Playwright: DOM accessibility & zero horizontal overflow audit across all student pages

**Simulation & Impact Model (P8)**
- `T-SIM-01` same seed (`42`, `7`, `1001`) twice each on fresh `_sim` DB + Redis → byte-identical output and identical `sha256`
- `T-SIM-02` different seeds differ; all rates in `[0, 1]`; counts are non-negative integers; sim refuses non-`_sim` DB (including `_e2e` and `_test`) and refuses dev/test/e2e Redis DB indexes
- `T-SIM-03` all 8 simulation invariants pass across all scenarios on 5 seeds (small config) and full-size seed 42
- `T-SIM-04` common random numbers: identical `worldHash` across scenarios for one seed
- `T-SIM-05` `hub-no-ai` (`scoring: false`) writes zero `RiskEvent`/`Redirect` rows; `hub-with-f4` writes `RiskEvent`s only for `READY` orders
- `T-SIM-06` `IdGen` sequential seeded generator produces identical IDs across two runs; production default preserves `randomUUID()`
- `T-SIM-07` legacy domain `createOrder` (no `restaurantId` or `items`) creates an order with empty items and null total; `ORDER BY` tie-breaks are deterministic
- `T-IM-01` `impact-core` reproduces `docs/05` §3 worked example fixture (`H=3200`, `F_avoided=160`, `253.3h`, `₹67,200`), reports honest negative savings plus `"FAILURE RATE INCREASES UNDER THESE INPUTS"` when `f1 >= f0`, applies signed Low/High multipliers, and rejects edge cases (`b=0`, `a=0`, `f0`/`f1` outside `[0, 1]`, empty/extra JSON keys, table/JSON mismatch, missing/unknown tag, `MEASURED` without source)
- `T-IM-02` `pnpm impact:check` passes on committed `docs/05` and exits non-zero when an input is modified
- `T-IM-03` sensitivity table sorted by absolute swing in `Gross_₹`, names top two inputs, and uses exact `docs/05` §4 multipliers (`Low`/`High`, `a` capped at `1` in `High`)

**Demo (P9)**
- `T-DEMO-01` fresh clone → full demo in 5 commands or fewer
- `T-E2E-01` happy path from order to `PICKED_UP`
- `T-E2E-02` one forced no-show reaches `REDIRECTED`, then `PICKED_UP` at the new hub

**Vercel Deployment (P10)**
- `T-DP-01` `API_BASE_PATH="/api"` mounts HTTP routes and Socket.IO under `/api` (root returns 404); `NODE_ENV="production"` sets `Secure; HttpOnly; SameSite=Lax` cookies; unset `WEB_ORIGIN` omits CORS headers
- `T-DP-02` production env guards fail fast on placeholder, short, or duplicate secrets, missing `INTERNAL_TOKEN`/`DEMO_STAFF_CODE` on `DEPLOY_TARGET=vercel`, or incomplete AI config when `AI_REDIRECT_ENABLED=true`, without printing secret values
- `T-DP-03` `/internal/*` routes require `Bearer <INTERNAL_TOKEN>` checked via `timingSafeEqual` (401 on wrong/missing, token redacted in pino logs); `/internal/maintenance` is idempotent; `/internal/demo-reset` is gated by `DEMO_RESET_ENABLED=true`
- `T-DP-04` two `createServer` instances with `@socket.io/redis-adapter` + Redis flush fan out `order.status` across instances
- `T-DP-05` two `RedisOffsetClock` instances synchronize demo clock offset via Redis across `/demo/clock/advance`
- `T-DP-06` `RISK_TICK_MODE=lazy` executes at most one tick per interval across 50 concurrent hub/rider reads, `off` executes none, and failing ticks never fail the HTTP response
- `T-DP-07` `DEMO_STAFF_CODE` required for rider and hub login (`timingSafeEqual`, 401 on wrong/missing); student login requires no staff code
- `T-DP-08` per-IP fixed-window rate limiter enforces 429 `RATE_LIMITED` + `Retry-After` behind `trust proxy`, exempts `/health`, fails open when Redis is unreachable, and enforces 100 kB body limit (`413`)
- `T-DP-09` date-relative IST slot generator handles IST day boundaries and month/year rollover (`Dec 31 -> Jan 1`) idempotently
- `T-DP-10` web realtime state machine downgrades `auto` after 5 s timeout / 3 failures to `polling`, caps reconnect backoff at 30 s, keeps `ws` out of polling, and keeps `poll` from opening sockets
- `T-DP-11` Playwright E2E with `VITE_REALTIME=poll` and `VITE_DEMO_BANNER=true` opens zero WebSockets, shows `"Demo with fictional data"` and `"Live (updates every 5 s)"`, and reflects status changes live within 8 s
- `T-DP-12` `scripts/smoke-remote.ts` refuses non-HTTPS non-localhost URLs and missing `SMOKE_CONFIRM=yes`, runs end-to-end against `pnpm vercel:local`, and leaks zero secrets/cookies/tokens in output
- `T-DP-13` `apps/api/src/vercel-url.ts` restores original `/api/...` route paths and query strings from Vercel `?__path=$1` rewrites and forwarded headers before Socket.IO and Express inspect `req.url`

## 3. Gates are commands, not opinions

Every phase's PASS condition in `docs/02-phases.md` is observable output. When you report a result, paste the output. "It should work" is not a result.

## 4. Per-commit checklist

- [ ] `pnpm check` green locally
- [ ] New or changed behaviour has a test with a catalog ID
- [ ] No new dependency without a pinned exact version and a lockfile change in the same commit
- [ ] No `console.log`, no `any`, no unused exports
- [ ] Docs updated if a contract changed

## 5. Simulation harness spec (P8)

Purpose: show system behaviour under controlled scenarios and **calibrate** the risk parameters. It is not evidence of real-world outcomes.

Inputs: `--seed`, `--students`, `--days`, `--scenario`.
Behaviour model (all parameters in one file, all tagged `ASSUMPTION` until replaced by survey data):
- Arrival lateness ~ distribution with configurable mean and spread
- No-show probability, with a per-student multiplier so some students are repeat offenders
- Order timing concentrated around meal peaks
- Hub choice weighted by distance

Scenarios:
| Name | What varies |
|---|---|
| `baseline-door` | Parametric door-style model (`MODEL`): order fails on `accessDraw < DOOR_ACCESS_FAIL_PROB` OR latent `noShow` (student lateness is excluded because riders call on door drops); `f0` is a simulated output |
| `hub-no-ai` | Hub and slots, F4 scoring off (`scoring: false`) |
| `hub-with-f4` | Hub and slots, F4 scoring on |
| `peak-congestion` | Skewed to a single slot to stress capacity |
| `hub-longer-hold` | Exploratory control (not pre-registered): `hub-no-ai` with static `+10` / `+15` min hold extension (capped at `MAX_HOLD_MINUTES`), via `calibrate.ts --mode followup` |

Output: a JSON file with counts (orders, failures, redirects saved, rider-minutes, drops) plus a hash of the config. Same seed + config → identical output. QR token scanning is not simulated in the engine loop (`applyTransition("pickup")` directly runs the post-verification step; QR verification is covered independently by `T-QR-*`).

Calibration procedure for risk thresholds:
1. Run `hub-no-ai` and record failures.
2. Sweep `T_WARN` and `T_REDIRECT` over a grid.
3. Choose the pair that minimizes failures subject to a cap on false-positive redirects (set the cap before looking at results; record it in `docs/05`).
4. Record before/after numbers and the grid in `docs/05`.

## 6. Problem validation (do this alongside P0–P4, not after)

The impact model is only as credible as its inputs. Collect these:

**Students (aim 8–12)** — 10 minutes each:
1. In the last month, how many times did you order food to campus?
2. How many of those had a problem at handoff (rider couldn't find you, couldn't enter, you weren't there)?
3. What did you do when it happened (cancel, walk out, call, nothing)?
4. Would you pick up at a hub if it was closer to the delivery partner and you got a live status? What would make you not do it?
5. What is the longest slot window you would tolerate to get a better price or reliability?
6. Would you order together with friends to a hub? What would you need to trust it?

**Riders or hub/gate staff (aim 3–5):**
1. How long does a typical campus drop take door-to-door?
2. What is the main cause of a failed drop?
3. How many orders could you drop together at one point if they were ready at the same time?
4. What stops you from doing that today?

**Survey (aim 50+ responses, Google Form):** frequency of ordering, share of orders with handoff problems, hub preference (yes/maybe/no), slot tolerance, group ordering willingness.

**Evidence log** — keep `docs/evidence.md` with one row per datapoint:

| Input | Value | Tag | Source | n | Date |
|---|---|---|---|---|---|
| baseline handoff problem rate | | MEASURED / BENCHMARK / ASSUMPTION | | | |

Tag rules:
- `MEASURED`: you collected it (state n and method)
- `BENCHMARK`: from a public source (cite it)
- `ASSUMPTION`: your estimate; give the reasoning, and include it in the sensitivity analysis
- `SIMULATED`: output of the discrete-event simulation harness (`apps/api/src/sim/`); cite scenario name, seed set, and governing `ASSUMPTION` parameters (e.g. `p_access`)

Be honest about sample size. With n=10 interviews you can say "students we spoke to reported…", not "students on campuses report…".

## 7. Validation of claims in the final deliverable

Before you present any number:
- [ ] Every number traces to a row in `docs/evidence.md` or to a script output
- [ ] Every `ASSUMPTION` is visible and appears in the sensitivity table
- [ ] The simulation is described as a simulation
- [ ] `pnpm tsx scripts/impact.ts` reproduces the numbers on slides and docs exactly
