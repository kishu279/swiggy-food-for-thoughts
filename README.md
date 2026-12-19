# Campus Drop

Students order via Swiggy and pick up at a campus hub inside a chosen time window, with shared group live tracking, single-use QR pickup verification, and deterministic failure-prevention holds and redirects.

For the full functional specification and detailed step-by-step operational flows ("what" and "when" for every role and background routine), see [SPEC.md](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/SPEC.md).

---

## 1. Repository Layout

| Path | Purpose |
|---|---|
| `packages/shared` | Shared Zod schemas, `OrderStatus` transition table (`state-machine.ts`), `deriveGroupStatus`, Socket.IO event schemas, typed `DomainError` codes |
| `apps/api` | Express 5 + Socket.IO server, Prisma 7 (`@prisma/adapter-pg`), Redis capacity/lock/rate-limit/clock helpers, F4 risk engine, deterministic simulation harness |
| `apps/web` | Vite + React 19 UI (student portal, live group tracking, QR pass, rider/hub desks, metrics summary) with WebSocket + 5 s polling fallback |
| `scripts` | Build, pin-check, local Vercel host emulator, remote smoke check, E2E harness, simulation/calibration, and impact model CLIs |
| `e2e` | Playwright end-to-end UI and polling fallback specs |
| `docs` | Architecture ([01-architecture.md](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/docs/01-architecture.md)), phase runbook ([02-phases.md](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/docs/02-phases.md)), testing ([03-testing-and-validation.md](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/docs/03-testing-and-validation.md)), deploy docs ([ENV.md](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/docs/deploy/ENV.md), [RUNBOOK.md](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/docs/deploy/RUNBOOK.md)) |

---

## 2. Prerequisites

- **Node.js:** `22.23.2` (pinned in [.nvmrc](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/.nvmrc))
- **Package manager:** `pnpm@12.3.4` (`engine-strict=true` and `save-exact=true` in `.npmrc`; do not use `npm` or `yarn`)
- **Docker + Docker Compose:** required for local Postgres (`postgres:17.12-alpine`) and Redis (`redis:7.4.12-alpine`)

---

## 3. Local Quickstart (Setup, Seed & Run)

1. **Install dependencies:**
   ```bash
   pnpm install --frozen-lockfile
   ```

2. **Configure local `.env`:**
   ```bash
   cp .env.example .env
   ```
   Keep the local `localhost:5432` and `localhost:6379` database/Redis URLs in `.env`, and fill `COOKIE_SECRET`, `QR_SECRET`, `INTERNAL_TOKEN` (32+ chars each via `openssl rand -hex 32`) plus `DEMO_STAFF_CODE` (8+ chars).

3. **Start Postgres and Redis:**
   ```bash
   docker compose up -d --wait
   ```

4. **Apply database migrations and generate Prisma Client:**
   ```bash
   pnpm --filter @campus-drop/api exec prisma migrate deploy
   pnpm db:generate
   ```

5. **Seed campus, hubs, and today's IST time slots:**
   ```bash
   pnpm seed:demo
   ```
   - `pnpm seed:demo` ([seed-demo.ts](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/scripts/seed-demo.ts)) runs `runMaintenance()` to upsert the campus, 3 hubs, date-relative IST meal windows (`today .. today + MAINTENANCE_SLOT_DAYS`), and Redis slot counters.
   - `pnpm --filter @campus-drop/api db:seed` runs the legacy static fixture seed ([seed.ts](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/apps/api/prisma/seed.ts)).

6. **Start API and Web dev servers (in two terminals):**
   ```bash
   pnpm --filter @campus-drop/api dev   # API + Socket.IO on http://localhost:3000
   pnpm --filter @campus-drop/web dev   # Vite dev server on http://localhost:5173
   ```

---

## 4. Build, Check & Operational Commands

### Build & Typecheck
| Command | What it does |
|---|---|
| `pnpm db:generate` | Generates Prisma 7 client in `apps/api` |
| `pnpm typecheck` | Runs `tsc --noEmit` across `packages/shared`, `apps/api`, and `apps/web` |
| `pnpm lint` | Runs ESLint boundary rules + Prettier formatting checks |
| `pnpm --filter @campus-drop/web build` | Builds `apps/web/dist` with Vite and checks the `250.00 kB` gzip JS budget (`scripts/check-bundle.mjs`) |
| `pnpm build:api` | Bundles `apps/api/src/vercel.ts` + `@campus-drop/shared` into plain-Node ESM `api/index.mjs` via `esbuild` |
| `pnpm check` | Full gate: `check:pins` -> `db:generate` -> `typecheck` -> `lint` -> `test` -> web build |

### Testing & E2E
| Command | Database / Scope |
|---|---|
| `pnpm test` | Runs pin-check tests, impact-core tests, and Vitest across all workspaces (`campus_drop_test` + Redis `/1`, `campus_drop_sim` + Redis `/3`) |
| `pnpm --filter @campus-drop/api test` | Runs all API integration & unit test suites (`globalSetup` creates/migrates `campus_drop_test` and `campus_drop_sim` automatically and truncates between tests) |
| `pnpm --filter @campus-drop/web test` | Runs Web unit tests |
| `pnpm --filter @campus-drop/shared test` | Runs Shared state-machine and group derivation unit tests |
| `pnpm ui:seed` | Seeds realistic multi-state data into `campus_drop_e2e` (Redis `/2`) for browser testing |
| `pnpm ui:dev` | Runs both E2E API (`:3101`) and built Web preview (`:4173`) against `campus_drop_e2e` |
| `pnpm ui:test` | Runs Playwright tests (`e2e/student-ui.spec.ts` and `e2e/realtime-poll.spec.ts`) |
| `pnpm ui:shots` | Captures mobile/desktop UI verification screenshots |

### Simulation & Impact Model
| Command | What it does |
|---|---|
| `pnpm sim` | Runs deterministic discrete-event simulation (`--seed 42 --scenario all`) using `campus_drop_sim` / Redis `/3` |
| `pnpm sim:calibrate` | Sweeps risk threshold grid & hold-extension controls (`calibrate.ts`) |
| `pnpm impact` | Computes low/base/high impact numbers from [05-impact-model.md](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/docs/05-impact-model.md) |
| `pnpm impact:check` | Verifies `docs/05-impact-model.md` outputs match the committed JSON block |
| `pnpm impact:test` | Runs Node test runner suite for `scripts/impact-core.test.ts` |

### Vercel Local Bundle & Cloud Deployment
| Command | What it does |
|---|---|
| `pnpm vercel:local --seed` | Builds `api/index.mjs` + `apps/web/dist`, runs `seed:demo`, and serves both on `http://127.0.0.1:3080` under plain Node `22.23.2` (no `tsx`) |
| `pnpm vercel:local --smoke` | Same as above + runs `/api/internal/maintenance` and `pnpm smoke:remote` end to end |
| `DATABASE_URL="<DIRECT_PG_URL>" DEPLOY_CONFIRM=yes pnpm deploy:migrate` | Runs `prisma migrate deploy` against a cloud DB (refuses `_test`, `_e2e`, `_sim`, `_drift`) |
| `SMOKE_BASE_URL="https://<app>.vercel.app" SMOKE_STAFF_CODE="<code>" SMOKE_CONFIRM=yes pnpm smoke:remote` | Runs non-destructive live HTTP/WS lifecycle verification (health, SPA, auth cookies, order -> assign -> arrive -> ready -> QR -> scan -> feedback) |

> **Vercel Deployment Note:** Never put production Neon or Upstash (`rediss://...`) credentials into local `.env`. Configure all production variables in **Vercel Dashboard -> Settings -> Environment Variables** per [ENV.md](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/docs/deploy/ENV.md) and follow [RUNBOOK.md](file:///home/k1shu/Desktop/codes/swiggy-food-for-thoughts/docs/deploy/RUNBOOK.md) (including calling `POST /api/internal/maintenance` once after deploy to create hubs, today's slots, and Redis counters).

---

## 5. Testing Database Isolation

| Purpose | Postgres DB Name | Redis DB Index |
|---|---|---|
| Local dev (`api dev`, `vercel:local`) | `campus_drop` | `/0` |
| API Vitest (`TEST_DATABASE_URL`) | `campus_drop_test` | `/1` |
| Playwright E2E (`E2E_DATABASE_URL`) | `campus_drop_e2e` | `/2` |
| Simulation (`SIM_DATABASE_URL`) | `campus_drop_sim` | `/3` |

Do not reuse the dev database for automated tests or simulations; `globalSetup` and the harness scripts refuse targets that violate these naming/index guards.
