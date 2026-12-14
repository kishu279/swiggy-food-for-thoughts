# Campus Drop — Vercel Deployment Runbook

> Scope: Prepare a **single-project, single-origin** public demo on Vercel (`/` serves the React SPA from `apps/web/dist`; `/api/*` and `/api/socket.io` are served by one Node serverless function `api/index.mjs`). Never paste, commit, or print live credentials in git or terminal logs.

---

## 1. Architecture & Compile Strategies

- **Same-origin layout (`vercel.json`):**
  - `outputDirectory`: `apps/web/dist`
  - `installCommand`: `pnpm install --frozen-lockfile`
  - `buildCommand`: `pnpm db:generate && pnpm build:api && pnpm --filter @campus-drop/web build`
  - `fluid`: `true` with `maxDuration: 300` on `api/index.mjs` (Hobby maximum under Fluid Compute)
  - `rewrites`: `/api` and `/api/(.*)` -> `/api/index.mjs`; `/((?!api(?:/|$)).*)` -> `/index.html`

- **Compile Strategy 1 (Primary — test this first):**
  - `scripts/build-vercel-api.mjs` bundles `apps/api/src/vercel.ts` + `@campus-drop/shared` + dependencies with `esbuild` into `api/index.mjs` (`platform: "node"`, `target: "node22"`, `format: "esm"`, `external: ["pg-native"]`).
  - `api/index.mjs` exports the Node `http.Server` default export from `createServer(...)` **without** `.listen()`, `setInterval`, or boot reconciliation.
  - Verified locally under plain Node 22.23 (`pnpm vercel:local --smoke`, which runs `node scripts/vercel-local-host.mjs` without `tsx`).

- **Compile Strategy 2 (Fallback if Strategy 1 hits a Vercel bundler/runtime issue):**
  - Replace `api/index.mjs` with `api/index.ts` re-exporting from compiled workspace packages (`packages/shared/dist` + `apps/api/dist` compiled via `tsc`), changing `@campus-drop/shared` exports from `./src/index.ts` to `./dist/index.js` during CI/build. Use Strategy 1 first unless `vercel build` or runtime logs report an incompatible module edge case.

---

## 2. Step-by-Step Deployment Checklist (11 Steps)

### Step 1 — Provision Managed PostgreSQL (Neon or Supabase)
1. Create a PostgreSQL 17 database.
2. Copy **two** connection strings if your provider separates pooled vs direct connections:
   - **Runtime (`DATABASE_URL`):** pooled URL (`-pooler` / PgBouncer transaction pooler, SSL `sslmode=require`). Keeping `DB_POOL_MAX=2` avoids exhausting connection limits across concurrent Vercel Function instances.
   - **Migration (`DIRECT_DATABASE_URL` / shell `DATABASE_URL` for step 5):** direct unpooled connection string (`sslmode=require`) for `prisma migrate deploy` advisory locks.

### Step 2 — Provision Managed Redis (Upstash)
1. Create a Redis database in the **same region** as your Vercel project (and Postgres) to keep latency low.
2. Copy the TLS connection URL (`rediss://...`) for `REDIS_URL`. `ioredis` connects using TLS automatically when the URL uses `rediss://`.

### Step 3 — Generate Demo Secrets Locally (Never Commit)
Generate strong random strings in your local terminal (never save them to tracked files):
```bash
openssl rand -hex 32   # COOKIE_SECRET (32+ chars)
openssl rand -hex 32   # QR_SECRET (32+ chars, must differ from COOKIE_SECRET)
openssl rand -hex 32   # INTERNAL_TOKEN (32+ chars, must differ from above)
```
Choose a staff passcode for demo staff logins (`DEMO_STAFF_CODE`, minimum 8 characters; students do not enter a code).

### Step 4 — Import Repository as One Vercel Project
1. In the Vercel Dashboard, import the repository with **Root Directory = `.` (repository root)**.
2. Keep Framework Preset = **Other** (or let `vercel.json` override build/output settings).
3. Verify **Fluid Compute** is enabled in Project Settings -> Functions (default on new projects since April 2025; `vercel.json` also sets `"fluid": true`).
4. Ensure Node.js version in Project Settings is **22.x** (matching `.nvmrc` `22.23.2`).

### Step 5 — Run Initial Database Migrations
From your local workstation using the **direct** database URL:
```bash
DATABASE_URL="<DIRECT_POSTGRES_URL>" DEPLOY_CONFIRM=yes pnpm deploy:migrate
```
- `scripts/deploy-migrate.ts` refuses `_test`, `_e2e`, `_sim`, and `_drift` databases and only prints `host` and `database` (never credentials).
- Confirm migrations finish with exit code `0` before triggering the production Vercel build.

### Step 6 — Configure Vercel Environment Variables
In Vercel Project Settings -> Environment Variables (Production + Preview if testing previews), add every variable documented in `docs/deploy/ENV.md`:
- Backend runtime: `NODE_ENV=production`, `DEPLOY_TARGET=vercel`, `API_BASE_PATH=/api`, `RISK_TICK_MODE=lazy`, `DB_POOL_MAX=2`, `MAINTENANCE_SLOT_DAYS=2`, `DEMO_CONTROLS=true`, `DEMO_RESET_ENABLED=false`, `SWIGGY_ADAPTER=mock`, `AI_REDIRECT_ENABLED=false`, `DATABASE_URL` (pooled), `REDIS_URL` (`rediss://...`), `COOKIE_SECRET`, `QR_SECRET`, `INTERNAL_TOKEN`, `DEMO_STAFF_CODE`.
- Frontend Vite build-time: `VITE_API_URL=/api`, `VITE_SOCKET_PATH=/api/socket.io`, `VITE_REALTIME=auto`, `VITE_DEMO_BANNER=true`.
- Keep `WEB_ORIGIN` **unset** (blank) so strict same-origin mode applies and CORS headers are not opened cross-origin.

### Step 7 — Deploy
Push to your connected branch (or deploy from Vercel Dashboard / CLI). Watch the build logs to confirm:
- `pnpm db:generate` succeeds
- `pnpm build:api` emits `api/index.mjs`
- `pnpm --filter @campus-drop/web build` finishes cleanly into `apps/web/dist`.

### Step 8 — Initialize Slots & Counters via `/api/internal/maintenance`
Vercel serverless functions do not reconcile slots on cold start. Seed campus, hubs, date-relative IST slots (`today .. today + MAINTENANCE_SLOT_DAYS`), and Redis slot counters immediately after deploy:
```bash
curl -sS -X POST "https://<your-app>.vercel.app/api/internal/maintenance" \
  -H "Authorization: Bearer <INTERNAL_TOKEN>"
```
Expected `200` JSON: `{"ok":true,"campusId":...,"hubsUpserted":3,"slotsCreated":...,"countersReconciled":...}`. Re-running this command is idempotent.

### Step 9 — Run the Remote Smoke Test
Run `pnpm smoke:remote` against your live URL:
```bash
SMOKE_BASE_URL="https://<your-app>.vercel.app" \
SMOKE_STAFF_CODE="<DEMO_STAFF_CODE>" \
SMOKE_CONFIRM=yes \
pnpm smoke:remote
```
Expected: HTTP `/api/health` shows `deployTarget=vercel`, SPA loads, JS/CSS assets return `200`, student/rider/hub logins succeed with `Secure; HttpOnly; SameSite=Lax` cookies, full order -> assign -> arrive -> ready -> QR -> scan -> feedback completes cleanly, and real-time event either succeeds via WebSocket or reports `WARN polling fallback required`.

### Step 10 — Risk Tick & Daily Maintenance Scheduling
- **Vercel Hobby Cron limit:** Hobby plan cron jobs in `vercel.json` allow **at most once per day** with `~1 hour` timing jitter, invoke production only via `GET`, and send `Authorization: Bearer <CRON_SECRET>`. That is too slow for `30 s` risk checks.
- **How P10 handles risk ticks (`RISK_TICK_MODE=lazy`):** Authenticated `GET /api/hub/orders` and `GET /api/rider/groups` calls opportunistically schedule at most one distributed risk tick every `RISK_JOB_INTERVAL_MS` (Redis `SET NX PX` gate + lock, run via `waitUntil` or 2 s timebox).
- **External trigger / cron:** If you want background risk evaluation with no active staff tab, configure an external scheduler (e.g., GitHub Actions schedule or cron ping) to hit `POST https://<your-app>.vercel.app/api/internal/risk-tick` with `Authorization: Bearer <INTERNAL_TOKEN>`, and call `POST /api/internal/maintenance` daily after IST midnight to extend future slots.

### Step 11 — Optional Demo Reset Control & Manual Two-Tab Check
- Keep `DEMO_RESET_ENABLED=false` during normal public demo operation. To allow emergency reset via `POST /api/internal/demo-reset`, temporarily set `DEMO_RESET_ENABLED=true`, call the endpoint with `Authorization: Bearer <INTERNAL_TOKEN>`, then switch it back to `false`.
- Verify live two-tab updates manually (follow `docs/progress/P10-manual-check.md`), then record your deployment URL and smoke summary in `docs/submission/LIVE.md`.

---

## 3. Troubleshooting

| Symptom | Likely Cause | Fix |
|---|---|---|
| Status badge shows `Live (updates every 5 s)` | WebSocket handshake failed or dropped after `maxDuration` (`300 s`) | Expected auto-fallback (`VITE_REALTIME=auto`). Verify Fluid Compute is `true` in Vercel Project Settings -> Functions and `VITE_SOCKET_PATH=/api/socket.io`. |
| `401 Unauthorized` on `/auth/demo` for `rider` / `hub` | Missing or mismatched `DEMO_STAFF_CODE` | Verify `DEMO_STAFF_CODE` in Vercel matches what you type in the UI staff code field. |
| `429 RATE_LIMITED` (`Retry-After` header) | Per-IP fixed-window limiter hit (`10/min` login, `20/min` orders, `60/min` scans) | Wait `Retry-After` seconds before retrying. |
| API startup fails (`500` in logs) | Production env guard rejected placeholder, short, or duplicate secret | Check `docs/deploy/ENV.md`: `COOKIE_SECRET`, `QR_SECRET`, and `INTERNAL_TOKEN` must all be distinct `>= 32`-char non-placeholder strings. |
| `409 SLOT_FULL` or empty slots list | Today's IST slots not generated yet | Call `POST /api/internal/maintenance` with `Bearer <INTERNAL_TOKEN>`. |
