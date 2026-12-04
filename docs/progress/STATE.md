# Campus Drop — Progress State

- **Current phase:** P0 (Foundation and guards — Commit 1 complete; awaiting verified GitHub Action tags for Commit 2 / CI)
- **Branch:** `phase/p0-foundation`
- **Last commit:** `chore(repo): init pnpm workspace with exact-version policy` (pending commit right after `pnpm check`)
- **Next task:** Add `.github/workflows/ci.yml` once verified GitHub Action SHAs/dates are confirmed, run CI commit (`chore(ci): add pin check, typecheck, lint, test pipeline`), then merge `phase/p0-foundation` to `develop`.
- **Open decisions / blockers:** `D-001` (`esbuild` postinstall ignored via `allowBuilds: { esbuild: false }`); awaiting verified GitHub Action tags for `actions/checkout`, `pnpm/action-setup`, `actions/setup-node`.
