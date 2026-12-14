# Vercel Deployment Research Notes (P10)

Every runtime and configuration fact below was verified directly against official Vercel documentation on **2026-12-14**.

---

## 1. Sources & Verified Dates

| Topic | URL | Doc `last_updated` | Read Date |
|---|---|---|---|
| WebSockets & Socket.IO | https://vercel.com/docs/functions/websockets | 2026-08-10 | 2026-12-14 |
| Express on Vercel | https://vercel.com/docs/frameworks/backend/express | 2026-11-14 | 2026-12-14 |
| Vercel Limits | https://vercel.com/docs/limits | — | 2026-12-14 |
| Functions Limitations | https://vercel.com/docs/functions/limitations | 2026-08-24 | 2026-12-14 |
| Cron Jobs Usage & Pricing | https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing | 2026-07-15 | 2026-12-14 |
| Managing Cron Jobs | https://vercel.com/docs/cron-jobs/manage-cron-jobs | — | 2026-12-14 |
| Monorepos | https://vercel.com/docs/monorepos | 2026-08-11 | 2026-12-14 |
| Project Configuration (`vercel.json`) | https://vercel.com/docs/project-configuration/vercel-json | — | 2026-12-14 |
| `@vercel/functions` API (`waitUntil`) | https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package | — | 2026-12-14 |

---

## 2. Key Facts Driving P10 Design

### 2.1 WebSockets & Socket.IO on Vercel Functions (`websockets`, read 2026-12-14)
- **Plan availability & Fluid Compute:** WebSockets are *"available on all plans"* and **require Fluid Compute to be enabled** (default for new projects created on or after **April 23, 2025**; explicit `"fluid": true` in `vercel.json` or Project Settings ensures it). No separate team permission is required on new Hobby/Pro teams beyond Fluid Compute being active.
- **Transport constraint (`transports: ['websocket']`):** Socket.IO defaults to HTTP long-polling, which breaks across ephemeral/multi-instance serverless routing. On Vercel Functions, `socket.io-client` **must** specify `transports: ["websocket"]` and the explicit mounted `path` (e.g., `/api/socket.io`).
- **Connection pinning & duration cap:** A WebSocket handshake begins as `GET` with `Upgrade` (passing through rewrites, firewall rules, and proxy headers) and pins the socket to one Function instance. Fluid Compute allows multiple concurrent WebSocket connections per instance, and connections automatically close when the function hits `maxDuration`. Clients **must** reconnect with exponential backoff (capped at `30 s`), re-join rooms, and refetch state on reconnect.
- **Multi-instance broadcast:** Reconnecting clients or HTTP requests from another client can land on different instances, so Socket.IO state and room fan-out **must** use an external pub/sub adapter (`@socket.io/redis-adapter` + external Redis).

### 2.2 Limits & Request Lifecycle (`limits`, `functions/limitations`, read 2026-12-14)
- **Hobby `maxDuration` & compute (with Fluid Compute):** **300 s (5 minutes) default and maximum duration**; **2 GB RAM / 1 vCPU** default and maximum; **250 MB** uncompressed function bundle limit; **4.5 MB** default request and response payload limit (`413 FUNCTION_PAYLOAD_TOO_LARGE`). Our API sets a stricter **100 kB** JSON body limit.
- **Background work after HTTP response (`@vercel/functions` / `waitUntil`):** Vercel freezes/suspends the function invocation once the HTTP response finishes unless background promises are registered via `waitUntil(promise)` (Fluid Compute request context `Symbol.for('@vercel/request-context')` / `@vercel/functions`) or awaited before responding. Therefore:
  - Realtime event publishing flushes through Redis via an ordered `PING` on the Socket.IO pub client (`<= 500 ms` timeout) before finishing post-commit handling.
  - Opportunistic lazy risk ticks (`RISK_TICK_MODE=lazy`) run after sending the HTTP response via `waitUntil` when the Vercel request context exists, or time-boxed up to `2000 ms` otherwise.

### 2.3 Cron Jobs (`schedules/cron-jobs/usage-and-pricing`, `cron-jobs/manage-cron-jobs`, read 2026-12-14)
- **Hobby schedule limits:** Legacy Cron Jobs (`vercel.json` `crons`) on Hobby are restricted to **once per day** per cron expression (sub-daily expressions fail deployment) and have **~1-hour timing jitter** (e.g., `0 1 * * *` runs anywhere in `01:00–01:59`). Also cron jobs invoke **only production deployments** (not previews) via **`GET` requests** and do not follow `3xx` redirects.
- **Cron auth header:** When `CRON_SECRET` is configured in Vercel, Vercel automatically sends `Authorization: Bearer <CRON_SECRET>`. Since Hobby daily cron is far too coarse for `30 s` risk checks, P10 runs `RISK_TICK_MODE=lazy` on hub/rider reads plus `POST /api/internal/risk-tick` (authenticated via `Authorization: Bearer <INTERNAL_TOKEN>`) for external schedulers or manual triggers, and documents the Hobby daily cron limit in `docs/deploy/RUNBOOK.md`.

### 2.4 Express, `http.Server`, & Monorepo Single-Origin Layout (`frameworks/backend/express`, `monorepos`, `vercel-json`, read 2026-12-14)
- **Single-project single-origin decision vs multi-project monorepo:** Vercel's `monorepos` doc defaults to importing separate Vercel projects per app (`apps/web`, `apps/api`). Doing so across two origins (`web.vercel.app` + `api.vercel.app`) creates cross-site cookie (`SameSite=Lax` / third-party cookie blocking) and CORS/WebSocket complexity. Deploying **one Vercel project at repo root** with `outputDirectory: "apps/web/dist"`, `rewrites` routing `/api/(.*)` to the single Node function `api/index`, and non-API paths falling back to `/index.html` keeps `/` and `/api/*` strictly **same-origin**.
- **Serverless entry shape:** The `websockets` doc requires exporting a Node `http.Server` (`export default server;`) rather than calling `.listen()`, with `Socket.IO` attached to that server (`path: "/api/socket.io"`). Extracting `createServer(deps)` provides `{ app, httpServer, io }` identically to both `apps/api/src/index.ts` (which still calls `.listen()`) and the serverless entry (which exports `httpServer` with no `.listen()`).
- **Workspace TypeScript compilation strategy:** `@campus-drop/shared` exports TypeScript source (`"main": "./src/index.ts"`), which plain Node 22.23 cannot import at runtime without compilation/bundling. Bundling the serverless entry with `esbuild` into a standalone plain-Node artifact (`api/index.mjs` or `api/index.cjs`, tested locally via `pnpm vercel:local` with plain `node` and zero `tsx`) avoids TypeScript imports at runtime while keeping `apps/web` and `packages/shared` untouched locally.
