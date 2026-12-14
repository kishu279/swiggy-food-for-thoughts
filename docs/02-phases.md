# 02 — Phase Runbook

One phase per session and per branch (`main <- develop <- phase/pN-<slug>`). Cut `phase/pN-<slug>` from `develop` and merge back into `develop` with `--no-ff` after the gate passes; merge `develop` into `main` with `--no-ff` only after `pnpm check` is green on `develop`, then tag `pN-done` (never merge to `main` or push unless asked). A phase is done only when its **gate** output is pasted and matches **PASS**.
Dependencies are listed **by name only**. Resolve and pin exact versions with the procedure in `AGENTS.md` §4.1.

## How to start a phase (paste this to the agent)

```
Start phase <PN>. Follow AGENTS.md §3 response format.
Read docs/02-phases.md for PN, docs/01-architecture.md for contracts,
docs/03-testing-and-validation.md for test IDs.
Do not touch anything outside PN scope. Pin versions via `pnpm view` first and tell me what you will pin.
```

## Status tracker (update after each merge)

| Phase | Name | Status | Gate output pasted |
|---|---|---|---|
| P0 | Foundation and guards | ☑ | ☑ |
| P1 | Domain model and contracts | ☑ | ☑ |
| P2 | Orders and pickup points (F1) | ☑ | ☑ |
| P3 | Delivery window (F3) | ☑ | ☑ |
| P4 | Groups and live tracking (F2) | ☑ | ☑ |
| P5 | Rider, hub, QR pickup | ☑ | ☑ |
| P6 | Failure prevention and redirect (F4) | ☑ | ☑ |
| P7 | Feedback and metrics | ☑ | ☑ |
| P8U1 | UI redesign part 1 (design system & student UX) | ☑ | ☑ |
| P8 | Simulation and impact model | ☑ | ☑ |
| P9 | Demo hardening | ☑ (in progress/deferred pre-P10 artifacts where scoped) | ☐ |
| P10 | Vercel deployment preparation | ☑ | ☑ |

---

## P0 — Foundation and guards

**Goal:** a clean, pinned, CI-guarded monorepo with nothing product-specific in it.

**Tasks**
1. `pnpm init`, workspace file, folders `apps/api apps/web packages/shared scripts docs`
2. `.nvmrc` (exact Node), root `engines`, `packageManager` field, `.npmrc` (`save-exact=true`, `engine-strict=true`)
3. TypeScript strict base config with `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`; per-package `tsconfig`
4. ESLint (typescript-eslint, `no-explicit-any` as error), Prettier
5. Vitest with one placeholder test per package
6. `scripts/check-pins.mjs` (reads every `package.json`, fails on `^ ~ * latest next`)
7. Root scripts: `check` = `check:pins` + `typecheck` + `lint` + `test`
8. GitHub Actions: run on push to `develop` and `main` and on PRs targeting either; setup pnpm and Node from `.nvmrc`, `pnpm install --frozen-lockfile`, `pnpm check`
9. Copy `AGENTS.md` and `docs/01..05` into the repo

**Deps (names):** typescript, @types/node, tsx, vitest, eslint, typescript-eslint, prettier
**Gate:** on a clean clone, `pnpm install --frozen-lockfile && pnpm check`
**PASS:** exit code 0, and `node scripts/check-pins.mjs` prints the number of packages checked with 0 violations. Then add `"typescript": "^5"` to any package.json temporarily and confirm the pin check fails; revert it.
**Commits**
- `chore(repo): init pnpm workspace with exact-version policy`
- `chore(ci): add pin check, typecheck, lint, test pipeline`
- `docs: add agent contract and build docs`

---

## P1 — Domain model and contracts

**Goal:** schema, state machine and shared zod contracts exist and are tested before any HTTP code.

**Tasks**
1. `docker-compose.yml` with Postgres and Redis (images pinned to exact tags; no `latest`)
2. Prisma schema per `docs/01` §2, including the indexes
3. `packages/shared`: schemas, `errors.ts`, `state-machine.ts` (+ `transition()`), `events.ts`
4. `prisma/seed.ts`: 1 campus, 3 hubs, 6 slots per hub, deterministic IDs
5. Unit tests for every legal and illegal transition

**Deps (names):** prisma, @prisma/client, @prisma/adapter-pg, pg, @types/pg, zod
**Gate:** `docker compose up -d && pnpm --filter api prisma migrate dev && pnpm --filter api prisma db seed && pnpm check`
**PASS:** migration applies, seed inserts 1 campus, 3 hubs, 18 slots (verify with a count query), tests `U-SM-*` all pass.
**Commits**
- `feat(db): add core schema, indexes and seed`
- `feat(shared): add order state machine and zod contracts`
- `test(shared): cover every legal and illegal transition`

---

## P2 — Orders and pickup points (F1)

**Goal:** a student can create an order to a hub; Swiggy is behind a port.

**Tasks**
1. `config.ts`, `clock.ts`, `logger.ts`, error mapper
2. `SwiggyPort` interface and `MockSwiggyAdapter` per `docs/04`
3. Routes: `POST /auth/demo`, `GET /hubs`, `POST /orders`, `GET /orders/:id`
4. `POST /orders` calls `SwiggyPort.placeOrder`, stores `swiggyOrderRef`, transitions `CREATED → CONFIRMED`
5. Integration tests against real Postgres via Docker

**Deps (names):** express, @types/express, cors, helmet, pino, supertest
**Gate:** `pnpm --filter @campus-drop/api exec vitest run test/orders.test.ts`
**PASS:** `T-API-01..04` pass. `POST /orders` with a hub returns 201 and status `CONFIRMED`. Invalid body returns 400 with the `{code,message}` shape.
**Commits**
- `feat(api): config, logger and error mapping`
- `feat(swiggy): port interface and mock adapter`
- `feat(api): hubs and order creation`

---

## P3 — Delivery window (F3)

**Goal:** slot capacity is enforced exactly, and dispatch batches by `hub + slot`.

**Tasks**
1. Redis client; booking algorithm exactly as `docs/01` §6
2. Boot-time reconciliation of `slot:*:booked` from Postgres
3. `GET /slots?hubId=` returns remaining capacity
4. `dispatch/batch.ts`: groups confirmed orders by `(hubId, slotId)`, assigns a rider id to the batch
5. Concurrency test

**Deps (names):** ioredis
**Gate:** `pnpm --filter @campus-drop/api exec vitest run test/slots.test.ts`
**PASS:** `T-CC-01` — 50 parallel bookings against capacity 10 yield exactly 10 successes and 40 `SLOT_FULL`; Redis counter equals 10; DB order count for the slot equals 10. Run it 20 times in a loop with 0 failures.
**Commits**
- `feat(slots): capacity-aware booking with redis counter`
- `feat(slots): boot reconciliation from postgres`
- `feat(dispatch): batch confirmed orders by hub and slot`
- `test(slots): concurrent booking cap`

---

## P4 — Groups and live tracking (F2)

**Goal:** members of a `hub + slot` group see one shared live state.

**Tasks**
1. Auto-create/attach `Group` on order confirm (unique on `(hubId, slotId)`)
2. `POST /groups/:id/join`, `GET /groups/:id`
3. Socket.io server with Redis adapter, rooms per `docs/01` §5, room-join authorization
4. Emit `order.status` and `group.updated` from the status-change path only
5. Web: Vite app shell, router, student tracking screen that subscribes to its group room

**Deps (names):** socket.io, @socket.io/redis-adapter, socket.io-client, react, react-dom, react-router-dom, vite, @vitejs/plugin-react
**Gate:** `pnpm --filter @campus-drop/api exec vitest run test/realtime.test.ts` and manual: open two browser tabs as two students in one group, trigger a rider status change via the API.
**PASS:** `T-RT-01` — both clients receive the same `order.status` within 1000 ms (p95 across 50 runs). A client not in the group receives nothing (`T-RT-02`).
**Commits**
- `feat(groups): auto-group by hub and slot`
- `feat(realtime): socket server with rooms and auth`
- `feat(web): live group tracking screen`

---

## P5 — Rider, hub, QR pickup

**Goal:** the full happy path from `ASSIGNED` to `PICKED_UP` with a verified QR.

**Tasks**
1. Rider route: `POST /rider/groups/:id/arrive` → `AT_HUB` for all members
2. Hub route: `POST /hub/orders/:id/ready` → `READY` and issue token
3. `qr/token.ts` per `docs/01` §7; `GET /orders/:id/qr`; `POST /hub/scan`
4. Web: student QR screen (render), hub scan screen (camera or paste-token fallback)

**Deps (names):** qrcode (render), one maintained browser QR scanner library (verify last publish date with `pnpm view <pkg> time.modified` before choosing)
**Gate:** `pnpm --filter @campus-drop/api exec vitest run test/qr.test.ts` plus `pnpm --filter @campus-drop/api exec vitest run test/pickup.test.ts`
**PASS:** `T-QR-01..05` — valid scan → 200 and `PICKED_UP`; second scan → 409 `TOKEN_USED`; tampered MAC → 400; expired (via injected Clock) → 410; verify p95 under 100 ms.
**Commits**
- `feat(rider): hub arrival transitions for a group`
- `feat(qr): signed single-use pickup token`
- `feat(hub): ready and scan endpoints`
- `feat(web): student QR and hub scan views`

---

## P6 — Failure prevention and redirect (F4)

**Goal:** the deterministic engine works and is calibrated; the LLM is optional polish.

**Tasks**
1. `risk/params.ts`, `risk/score.ts` (pure), `risk/actions.ts` (closed action set)
2. `risk/job.ts`: BullMQ repeatable job at `RISK_JOB_INTERVAL_MS` on `READY` orders (`risk < T_WARN` no-op; `T_WARN <= risk < T_REDIRECT` notify or `EXTEND_HOLD` capped at `MAX_HOLD_MINUTES`; `risk >= T_REDIRECT` `MOVE_TO_NEAREST_HUB` via `READY → REDIRECTED`); also fires `READY → FAILED_PICKUP` only when `now > holdUntil` with no pickup; writes `RiskEvent`, emits `risk.redirect`
3. Redirect application: `READY → REDIRECTED` (and late-rescue `FAILED_PICKUP → REDIRECTED`) via `transition()`, creating a `Redirect` row, updating `Order.hubId`/`slotId`, joining the target group, and consuming target capacity via `docs/01` §6; `REDIRECTED --arrive_hub--> AT_HUB`
4. `risk/llm.ts` behind `AI_REDIRECT_ENABLED`, zod-validated output, template fallback
5. Tests for each scenario

**Deps (names):** bullmq, @anthropic-ai/sdk
**Gate:** `pnpm --filter @campus-drop/api exec vitest run test/risk.test.ts`
**PASS:** `T-RK-01..06` — each seeded scenario yields its expected action; with the AI flag off and with a forced LLM timeout, the same scenarios still pass; the model can never change the selected action (`T-RK-06`).
**Commits**
- `feat(risk): deterministic pickup-failure scoring`
- `feat(redirect): closed action set and application`
- `feat(risk): scheduled scoring job`
- `feat(ai): optional message drafting with template fallback`

---

## P7 — Feedback and metrics

**Goal:** every number the impact model needs is captured as an event.

**Tasks**
1. `POST /feedback`
2. `MetricEvent` emission points: `order_created`, `slot_booked`, `pickup_success`, `failed_pickup`, `redirect_saved`, `rider_wait_seconds`, `door_equivalent_stop` (see `docs/05` for definitions)
3. `GET /metrics/summary`

**Deps (names):** none new
**Gate:** `pnpm --filter @campus-drop/api exec vitest run test/metrics.test.ts`
**PASS:** `T-MT-01..03` — after a scripted run of N orders, the summary counts equal the known N-derived expectations exactly.
**Commits**
- `feat(feedback): post-pickup rating`
- `feat(metrics): event capture at transition points`
- `feat(metrics): summary endpoint`

---

## P8 — Simulation and impact model

**Goal:** reproducible numbers with explicit evidence tags.

**Tasks**
1. `scripts/simulate.ts`: seeded RNG, scenarios in `docs/03` §5, writes `MetricEvent`s through the real domain code (not shortcuts)
2. Calibrate risk thresholds on the simulation (record the before/after in `docs/05`)
3. `scripts/impact.ts` reads inputs from `docs/05` JSON block and prints low/base/high
4. Update `docs/05` with the tags and sources you actually collected

**Deps (names):** none new
**Gate:** `pnpm tsx scripts/simulate.ts --seed 42 && pnpm tsx scripts/impact.ts`
**PASS:** Running with the same seed twice produces byte-identical output (`T-SIM-01`). Output matches the numbers in `docs/05` to the stated rounding.
**Commits**
- `feat(impact): seeded simulation through real domain code`
- `feat(risk): calibrate thresholds on simulation`
- `docs(impact): add model inputs, tags and reproducible script`

---

## P9 — Demo hardening

**Goal:** someone else can run the full demo in 5 commands or fewer.

**Tasks**
1. `pnpm demo:reset` (compose up, migrate, seed, scenario seed)
2. One Playwright smoke flow covering the happy path and one redirect
3. README: architecture diagram, 5-command quickstart, user journey, link to `docs/04` and `docs/05`
4. 3-minute demo script `docs/demo-script.md` (timings per step)

**Deps (names):** @playwright/test
**Gate:** fresh clone in a temp directory, run only the README quickstart, then `pnpm e2e`
**PASS:** `T-DEMO-01` (5 commands or fewer) and `T-E2E-01..02` pass.
**Commits**
- `chore(demo): one-command reset and scenario seed`
- `test(web): e2e happy path and redirect`
- `docs: readme, quickstart and demo script`

---

## P10 — Vercel deployment preparation

**Goal:** prepare and locally verify a single-project, single-origin Vercel deployment (`/` SPA + `/api/*` serverless Node function with external Postgres + Redis) without touching production credentials or breaking local dev.

**Tasks**
1. Extract `createServer` factory returning `{ app, httpServer, io }` shared by `index.ts` and `vercel.ts` without `.listen()` or background loops in serverless mode; mount HTTP and Socket.IO under `API_BASE_PATH` (`/api` on Vercel)
2. Add production guards and deployment env config (`DEPLOY_TARGET`, `RISK_TICK_MODE`, `INTERNAL_TOKEN`, `DEMO_STAFF_CODE`, `DB_POOL_MAX`, `MAINTENANCE_SLOT_DAYS`, `DEMO_RESET_ENABLED`)
3. Externalize demo clock to Redis (`RedisOffsetClock`), add `RISK_TICK_MODE=lazy` + `/internal/*` Bearer routes (`maintenance`, `risk-tick`, `demo-reset`), staff passcode, Redis IP rate limiter, and `100kb` JSON limit
4. Add `VITE_REALTIME=auto|ws|poll` with WebSocket transport, adapter Redis `PING` flush, 5 s polling fallback, and `"Demo with fictional data"` banner
5. Add `vercel.json`, `scripts/build-vercel-api.mjs` (`esbuild`), `scripts/vercel-local.ts`, `scripts/deploy-migrate.ts`, `scripts/smoke-remote.ts`, `docs/deploy/{RESEARCH,ENV,RUNBOOK}.md`, and tests `T-DP-01..12`

**Deps (names):** `esbuild` (`devDependency`)
**Gate:** `pnpm check`, `pnpm vercel:local --smoke`, `pnpm ui:seed && pnpm ui:test`, 20-run concurrency loops (`T-CC-01`, `T-GR-04`, `T-QR-06`, `T-RK-10`, `T-DP-04`), clean `pnpm install --frozen-lockfile && pnpm check`, `pnpm audit`
**PASS:** `T-DP-01..12` pass cleanly; plain-Node bundle passes `smoke:remote`; `pnpm check` and `pnpm audit` green with zero secret leaks.

---

## Cut order if time runs short

1. P6 LLM drafting (keep the deterministic engine)
2. `SwiggyMcpAdapter` (keep the mock)
3. Playwright (keep manual demo script)
4. Never cut: P3 concurrency test, P5 single-use QR, P8 evidence tags
