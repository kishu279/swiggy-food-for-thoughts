# Campus Drop — Progress State

- **Current phase:** P8 preflight hygiene in progress (branched `chore/p8-hygiene` from `develop` at `e2d7e07`; P8U1 complete).
- **Branch:** `chore/p8-hygiene`
- **Last commit:** `docs(db): record P8 preflight dev migrate status`
- **Next task:** Cut `phase/p8-simulation` from `develop` after hygiene merge and execute P8 simulation & impact model.
- **Open decisions / blockers:** None (`D-001`..`D-022` logged in `docs/decisions.md`; `P8U1` manual review rubric ready in `docs/progress/P8U1-manual-check.md`).

## Release checklist carry-overs

1. `pnpm-workspace.yaml` overrides for `effect` (`3.22.5`) and `ws` (`8.23.0`): re-run `pnpm audit` and test removing each override at release; remove it if the audit stays clean without it.
2. CI has never run on GitHub (not pushed yet).
3. UI screens manually verified by the user: pending.
4. Swiggy MCP spike (`docs/04-swiggy-integration.md`) not done.
5. Camera QR scan not done (`D-014`).
6. The dev database slots were seeded with UTC-relative/fixed hours (three of six per hub at night in `Asia/Kolkata`): the P9 demo seed must generate slots relative to today in campus time using real meal windows.
7. Known gaps carried over from `docs/progress/P8U1.md`:
   - `features/legacy/` (`RiderPage`, `HubPage`, `MetricsPage`) still use the pre-redesign unstyled layout inside the new `AppShell` (scoped to `P8U2`).
   - `restaurant` and `admin` roles are out of scope for `P8U1`.
   - Demo session state lives only in React memory (respecting the theme-only `localStorage` constraint without adding a `GET /auth/me` route), so a full browser refresh (`F5`) returns to `/login`.
   - 28 of the 51 screenshots were verified programmatically (non-empty PNGs + `T-UI-07` DOM/a11y/overflow checks across all student routes) while 23 representative screens were inspected directly via `read_file`.
