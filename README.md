# Campus Drop

Students order via Swiggy and pick up at a campus hub inside a chosen time window, with shared group live tracking, single-use QR pickup verification, and deterministic failure-prevention holds and redirects.

For the full functional specification and detailed step-by-step operational flows ("what" and "when" for every role and background routine), see [SPEC.md](SPEC.md).

---

## 1. Repository Layout

| Path | Purpose |
|---|---|
| `packages/shared` | Shared Zod schemas, `OrderStatus` transition table (`state-machine.ts`), `deriveGroupStatus`, Socket.IO event schemas, typed `DomainError` codes |
| `apps/api` | Express 5 + Socket.IO server, Prisma 7 (`@prisma/adapter-pg`), Redis capacity/lock/rate-limit/clock helpers, F4 risk engine, deterministic simulation harness |
| `apps/web` | Vite + React 19 UI (student portal, live group tracking, QR pass, rider/hub desks, metrics summary) with WebSocket + 5 s polling fallback |
| `scripts` | Build, pin-check, local Vercel host emulator, remote smoke check, E2E harness, simulation/calibration, and impact model CLIs |
| `e2e` | Playwright end-to-end UI and polling fallback specs |
| `docs` | Architecture ([01-architecture.md](docs/01-architecture.md)), phase runbook ([02-phases.md](docs/02-phases.md)), testing ([03-testing-and-validation.md](docs/03-testing-and-validation.md)), deploy docs ([ENV.md](docs/deploy/ENV.md), [RUNBOOK.md](docs/deploy/RUNBOOK.md)) |

---

## 2. Prerequisites

- **Node.js:** `22.23.2` (pinned in [.nvmrc](.nvmrc))
- **Package manager:** `pnpm@12.3.4` (`engine-strict=true` and `save-exact=true` in `.npmrc`; do not use `npm` or `yarn`)
- **PostgreSQL 17 & Redis 7.4+:** remote managed databases configured via `.env` (for example, Neon/Supabase + Upstash). Docker is **not** required unless you want to run local containers for manual development (see [Section 6](#6-optional-local-database-setup-with-docker-manual-development)).

---

## 3. Build & Run Commands

**Install dependencies and configure `.env` for your remote databases:**

```bash
pnpm install --frozen-lockfile
cp .env.example .env
# Set remote DATABASE_URL, REDIS_URL (and TEST_*/SIM_* URLs if running tests/sim)
# Fill COOKIE_SECRET, QR_SECRET, INTERNAL_TOKEN (32+ chars) and DEMO_STAFF_CODE (8+ chars)
```

**Generate Prisma Client, run migrations, and seed demo data:**

```bash
pnpm db:generate
pnpm --filter @campus-drop/api exec prisma migrate deploy
pnpm seed:demo
```

- If your managed Postgres separates pooled runtime URLs from direct migration URLs, run migrations against the direct URL instead:
  ```bash
  DATABASE_URL="<DIRECT_PG_URL>" DEPLOY_CONFIRM=yes pnpm deploy:migrate
  ```
- `pnpm seed:demo` runs maintenance to upsert the campus, 3 hubs, date-relative IST meal windows, and Redis slot counters.
- `pnpm --filter @campus-drop/api db:seed` runs the legacy static fixture seed instead.

**Build the app:**

```bash
pnpm --filter @campus-drop/web build   # Web bundle -> apps/web/dist
pnpm build:api                         # API bundle -> api/index.mjs
# Or run all checks and the web build together:
pnpm check
```

**Run in development (two terminals):**

```bash
# Terminal 1: API + Socket.IO -> http://localhost:3000
pnpm --filter @campus-drop/api dev

# Terminal 2: Web UI -> http://localhost:5173
pnpm --filter @campus-drop/web dev
```

Open `http://localhost:5173`.

**Run the production-style local bundle (single origin, plain Node):**

```bash
pnpm vercel:local --seed
```

Open `http://127.0.0.1:3080` (or run `pnpm vercel:local --smoke` to also run the end-to-end smoke check).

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
| `pnpm impact` | Computes low/base/high impact numbers from [05-impact-model.md](docs/05-impact-model.md) |
| `pnpm impact:check` | Verifies `docs/05-impact-model.md` outputs match the committed JSON block |
| `pnpm impact:test` | Runs Node test runner suite for `scripts/impact-core.test.ts` |

### Vercel Local Bundle & Cloud Deployment
| Command | What it does |
|---|---|
| `pnpm vercel:local --seed` | Builds `api/index.mjs` + `apps/web/dist`, runs `seed:demo`, and serves both on `http://127.0.0.1:3080` under plain Node `22.23.2` (no `tsx`) |
| `pnpm vercel:local --smoke` | Same as above + runs `/api/internal/maintenance` and `pnpm smoke:remote` end to end |
| `DATABASE_URL="<DIRECT_PG_URL>" DEPLOY_CONFIRM=yes pnpm deploy:migrate` | Runs `prisma migrate deploy` against a cloud DB (refuses `_test`, `_e2e`, `_sim`, `_drift`) |
| `SMOKE_BASE_URL="https://<app>.vercel.app" SMOKE_STAFF_CODE="<code>" SMOKE_CONFIRM=yes pnpm smoke:remote` | Runs non-destructive live HTTP/WS lifecycle verification (health, SPA, auth cookies, order -> assign -> arrive -> ready -> QR -> scan -> feedback) |

> **Vercel Deployment Note:** Keep production Neon/Upstash credentials separate from dev/test `.env` databases and never commit `.env`. Configure all production variables in **Vercel Dashboard -> Settings -> Environment Variables** per [ENV.md](docs/deploy/ENV.md) and follow [RUNBOOK.md](docs/deploy/RUNBOOK.md) (including calling `POST /api/internal/maintenance` once after deploy to create hubs, today's slots, and Redis counters).

---

## 5. Testing Database Isolation

| Purpose | Postgres DB Name | Redis DB Index |
|---|---|---|
| Dev (`api dev`, `vercel:local`) | `campus_drop` | `/0` |
| API Vitest (`TEST_DATABASE_URL`) | `campus_drop_test` | `/1` |
| Playwright E2E (`E2E_DATABASE_URL`) | `campus_drop_e2e` | `/2` |
| Simulation (`SIM_DATABASE_URL`) | `campus_drop_sim` | `/3` |

Do not reuse your dev or production database for automated tests or simulations; `globalSetup` and the harness scripts refuse targets that violate these naming/index guards.

---

## 6. Optional: Local Database Setup with Docker (Manual Development)

Use [docker-compose.yml](docker-compose.yml) only if you want local PostgreSQL (`postgres:17.12-alpine`) and Redis (`redis:7.4.12-alpine`) containers instead of remote databases: 

1. **Start local Postgres and Redis:**
   ```bash
   docker compose up -d --wait
   ```

2. **Use the default local connection strings in `.env`** (already populated by `.env.example`):
   ```env
   DATABASE_URL=postgresql://campus:campus_dev_only@localhost:5432/campus_drop?schema=public
   TEST_DATABASE_URL=postgresql://campus:campus_dev_only@localhost:5432/campus_drop_test?schema=public
   SIM_DATABASE_URL=postgresql://campus:campus_dev_only@localhost:5432/campus_drop_sim?schema=public
   REDIS_URL=redis://localhost:6379
   TEST_REDIS_URL=redis://localhost:6379/1
   SIM_REDIS_URL=redis://localhost:6379/3
   ```

3. **Generate Prisma Client, migrate, and seed:**
   ```bash
   pnpm db:generate
   pnpm --filter @campus-drop/api exec prisma migrate deploy
   pnpm seed:demo
   ```

4. **Stop or reset local containers when finished:**
   ```bash
   docker compose down      # Stop containers (keeps pgdata volume)
   docker compose down -v   # Stop containers and wipe local pgdata volume
   ```
