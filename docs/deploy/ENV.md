# Vercel Environment Variables Reference

Configure these variables in **Vercel Dashboard -> Project Settings -> Environment Variables** (Production & Preview). Never commit real secret values or connection strings to git.

## 1. Backend Serverless Function (`apps/api/src/config.ts`)

| Variable | Required on Vercel | Default (Local) | Format / Rules | Purpose |
|---|---|---|---|---|
| `NODE_ENV` | Yes (`production`) | `development` | `development \| test \| production` | Enables `Secure` cookies and production secret hygiene guards. |
| `DEPLOY_TARGET` | Yes (`vercel`) | `local` | `local \| vercel` | Activates Vercel defaults (`API_BASE_PATH=/api`, `RISK_TICK_MODE=lazy`, `DB_POOL_MAX=2`) and requires `INTERNAL_TOKEN` + `DEMO_STAFF_CODE`. |
| `API_BASE_PATH` | Optional (`""` or `"/api"`) | `""` locally, `"/api"` on Vercel | Must be `""` or start with `/` | Mounts Express routes and Socket.IO (`/api/socket.io`). |
| `RISK_TICK_MODE` | Optional | `interval` locally, `lazy` on Vercel | `interval \| lazy \| off` | Controls risk scoring trigger (`lazy` recommended on serverless). |
| `DATABASE_URL` | Yes | Local Docker URL | Postgres URL (`sslmode=require`; use provider's **pooled** URL at runtime) | Prisma + `pg` adapter database connection. |
| `REDIS_URL` | Yes | Local Redis URL | Redis URL (`rediss://...` for TLS providers such as Upstash) | Slot capacity counters, `@socket.io/redis-adapter`, shared demo clock, rate limits, lazy tick lock. |
| `DB_POOL_MAX` | Optional | `5` locally, `2` on Vercel | Integer `1..50` | Keeps per-instance PG connection pool small under serverless concurrency. |
| `COOKIE_SECRET` | Yes | None | Minimum `32` chars, non-placeholder, distinct from `QR_SECRET` & `INTERNAL_TOKEN` | HMAC-SHA256 key signing the `cd_session` demo cookie. |
| `QR_SECRET` | Yes | None | Minimum `32` chars, non-placeholder, distinct from `COOKIE_SECRET` & `INTERNAL_TOKEN` | HMAC-SHA256 key signing short-lived hub pickup QR tokens. |
| `INTERNAL_TOKEN` | Yes | None | Minimum `32` chars, non-placeholder, distinct from other secrets | `Authorization: Bearer <INTERNAL_TOKEN>` secret for `/api/internal/*`. |
| `DEMO_STAFF_CODE` | Yes when `DEMO_CONTROLS=true` | None | Minimum `8` chars, non-placeholder | Passcode required in `POST /api/auth/demo` for `rider` and `hub` demo roles. |
| `DEMO_CONTROLS` | Optional (`true` for public demo) | `false` | `"true" \| "false"` | Enables Redis-backed demo clock advancement (`/api/demo/clock/advance`). |
| `DEMO_RESET_ENABLED` | Optional (`false` recommended) | `false` | `"true" \| "false"` | Enables `POST /api/internal/demo-reset`; keep `"false"` normally and enable briefly only for resets. |
| `MAINTENANCE_SLOT_DAYS` | Optional | `2` | Integer `0..14` | Number of future days (IST) of meal pickup slots maintained by `/api/internal/maintenance`. |
| `WEB_ORIGIN` | **Leave unset** on single-origin Vercel | Optional URL | Valid URL or unset | Enables CORS only for split-origin local dev; unset keeps strict same-origin behavior. |
| `SWIGGY_ADAPTER` | Optional | `mock` | `mock \| mcp` | Startup throws `NOT_SUPPORTED` if set to `mcp`. |
| `AI_REDIRECT_ENABLED` | Optional (`false`) | `false` | `"true" \| "false"` | Requires valid HTTPS `AI_BASE_URL`, `AI_MODEL`, and `AI_API_KEY` when `"true"`. |
| `QR_GRACE_MINUTES` | Optional | `15` | Non-negative int | Minutes after `slot.endsAt` before QR pickup token expires. |
| `HOLD_MINUTES` | Optional | `15` | Positive int | Default initial hold window after `slot.endsAt`. |
| `MAX_HOLD_MINUTES` | Optional | `30` | Positive int | Maximum `holdUntil` extension past `slot.endsAt`. |
| `RISK_JOB_INTERVAL_MS` | Optional | `30000` | Positive int | Minimum interval (ms) between lazy/interval risk ticks. |
| `LOG_LEVEL` | Optional | `info` | `fatal..silent` | Pino log level (`secret` / `authorization` / `token` / `staffCode` / `note` redacted). |

## 2. Frontend Vite Build-Time Variables (`apps/web`)

| Variable | Recommended Value on Vercel | Default (Dev) | Purpose |
|---|---|---|---|
| `VITE_API_URL` | `/api` | `/api` in prod build, `http://localhost:3000` in dev | API prefix for same-origin requests. |
| `VITE_SOCKET_PATH` | `/api/socket.io` | `/api/socket.io` when `VITE_API_URL=/api`, else `/socket.io` | Socket.IO mount path matching `API_BASE_PATH`. |
| `VITE_REALTIME` | `auto` | `auto` | `auto` connects over WebSocket and falls back to 5 s polling after 5 s timeout or 3 failures; `ws` forces socket-only; `poll` disables sockets cleanly. |
| `VITE_DEMO_BANNER` | `true` | `false` | Displays persistent `"Demo with fictional data"` banner across the shell. |

## 3. Direct Database Migrations & Smoke CLI (Run from Local Workstation Only)

These are **not** stored in Vercel Environment Variables; supply them transiently in your local shell when running maintenance CLIs:

- `DATABASE_URL` (**direct unpooled** URL) + `DEPLOY_CONFIRM=yes` -> `pnpm deploy:migrate`
- `SMOKE_BASE_URL` (`https://<your-app>.vercel.app`), `SMOKE_STAFF_CODE`, `SMOKE_CONFIRM=yes` -> `pnpm smoke:remote`
