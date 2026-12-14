# Campus Drop — Progress State

- **Current phase:** P10 complete (`phase/p10-vercel` merged into `develop`).
- **Branch:** `develop`
- **Last commit:** P10 merge (`docs/progress/P10.md` + Vercel deployment prep & verification).
- **Next task:** Wait for user account-side Vercel deployment (`"deployed: <url>"`) and run `pnpm smoke:remote`, OR await next user directive (`go P8U2` / `go P9`).
- **Open decisions / blockers:** None (`D-001`..`D-031` logged in `docs/decisions.md`).

## Release checklist carry-overs

1. `pnpm-workspace.yaml` overrides for `effect` (`3.22.5`) and `ws` (`8.23.0`): re-run `pnpm audit` and test removing each override at release; remove it if the audit stays clean without it (`pnpm audit` is currently clean).
2. CI has never run on GitHub (not pushed yet).
3. Live Vercel deployment & UI screens manual verification pending user deploy (`docs/submission/LIVE.md`, `docs/progress/P10-manual-check.md`).
4. Swiggy MCP spike (`docs/04-swiggy-integration.md`) not done.
5. Camera QR scan not done (`D-014`).
6. Date-relative IST demo slots are implemented in `scripts/seed-demo.ts` and `/api/internal/maintenance`; P9 legacy demo-hardening docs/reset polish still pending if P9 runs separately.
7. Known gaps carried over from `docs/progress/P8U1.md`:
   - `features/legacy/` (`RiderPage`, `HubPage`, `MetricsPage`) still use the pre-redesign unstyled layout inside the new `AppShell` (scoped to `P8U2`).
   - `restaurant` and `admin` roles are out of scope for `P8U1`.
   - Demo session state lives only in React memory (respecting the theme-only `localStorage` constraint without adding a `GET /auth/me` route), so a full browser refresh (`F5`) returns to `/login`.
   - 28 of the 51 screenshots were verified programmatically (non-empty PNGs + `T-UI-07` DOM/a11y/overflow checks across all student routes) while 23 representative screens were inspected directly via `read_file`.
