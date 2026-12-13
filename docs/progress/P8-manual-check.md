# P8 Manual Check — Simulation, Calibration, and Impact Model

Use these exact steps to verify P8 reproducibility and impact calculations locally.

## 1. Prerequisites

1. Start Postgres and Redis from the repo root:
   ```bash
   docker compose up -d --wait
   ```
2. Export local `.env` variables so `apps/api/src/config.ts` validates when CLI scripts load domain modules:
   ```bash
   set -a && source .env && set +a
   ```

## 2. Verify Simulation Determinism (CLI)

Run the simulation twice on seed `42` and compare SHA-256 checksums:

```bash
pnpm tsx scripts/simulate.ts --seed 42 --scenario all --out /tmp/sim-42-a.json
pnpm tsx scripts/simulate.ts --seed 42 --scenario all --out /tmp/sim-42-b.json
sha256sum /tmp/sim-42-a.json /tmp/sim-42-b.json
cmp -s /tmp/sim-42-a.json /tmp/sim-42-b.json && echo "BYTE-IDENTICAL"
rm -f /tmp/sim-42-a.json /tmp/sim-42-b.json
```

**Expected output:**

- `[sim] db=campus_drop_sim redisIndexes={dev:0,test:1,e2e:2,sim:3} seed=42 scenario=all students=400 days=3`
- Both SHA-256 digests equal `fae2948e649591c6e364ae7a1e34b879473c4cb369417ec3fc958dc905dc09ad` (`BYTE-IDENTICAL`).

## 3. Verify Impact Model Reproduction & Integrity

```bash
pnpm impact
pnpm impact:check
```

**Expected output:**

- `pnpm impact` prints the Low (`₹14,162`), Base (`₹40,155`), and High (`₹62,811`) scenarios plus top two sensitive inputs (`f0` swing `₹56,576`, `a` swing `₹40,165`).
- `pnpm impact:check` exits `0` with `impact:check PASS (.../docs/05-impact-model.md)`.
- Editing any JSON value in `docs/05-impact-model.md` §5 without updating `§1` causes `pnpm impact:check` to exit `1` (`Table/JSON mismatch`).

## 4. Inspect Follow-Up Evidence Artifacts

- Break-even door failure sweep (`p_access` linear interpolation): `docs/progress/evidence/P8-door-breakeven.csv`
- Pre-registered calibration grid & held-out evaluation: `docs/progress/evidence/P8-calibration.json`, `docs/progress/evidence/P8-calibration-grid.csv`
- Exploratory static hold-extension control: `docs/progress/evidence/P8-hold-control.csv`
- Paired summary & break-even JSON: `docs/progress/evidence/P8-followup-analysis.json`
