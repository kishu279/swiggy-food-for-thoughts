# Campus Drop — Live Deployment Verification Record

> Security reminder: Do **not** paste `COOKIE_SECRET`, `QR_SECRET`, `INTERNAL_TOKEN`, `DEMO_STAFF_CODE`, `DATABASE_URL`, `REDIS_URL`, cookies, or raw QR tokens into this file.

## Deployment Metadata

- **Deployment URL:** `https://<pending-user-deploy>.vercel.app`
- **Deployed Date:** `<YYYY-MM-DD>`
- **Git Commit:** `<develop merge commit SHA>`
- **Postgres Provider / Region:** `<Neon | Supabase — region>`
- **Redis Provider / Region:** `<Upstash — region>`
- **WebSocket Status:** `<OK | Polling fallback (5 s) verified>`

---

## Remote Smoke Check Output (`pnpm smoke:remote`)

Paste the non-secret summary table printed by `SMOKE_BASE_URL=... SMOKE_STAFF_CODE=... SMOKE_CONFIRM=yes pnpm smoke:remote`:

```text
<paste non-secret smoke table here>
```

---

## Manual Verification (`docs/progress/P10-manual-check.md`)

- [ ] Landing SPA & persistent `"Demo with fictional data"` banner verified
- [ ] Student login succeeds without `staffCode`; hub/rider login rejects wrong `staffCode` (`401`) and accepts configured `DEMO_STAFF_CODE`
- [ ] Order creation -> Dispatch assign -> Rider arrive -> Hub mark ready -> QR render -> Hub scan -> Student feedback end-to-end verified
- [ ] Two-tab live update observed (`Live` over WebSocket OR `Live (updates every 5 s)` auto-fallback)
- [ ] Refreshing mid-session returns cleanly to `/login` without stale errors
