# P8 Pre-Registration — F4 Risk Threshold Calibration

Committed prior to executing any calibration sweep or sensitivity sweep and prior to generating any `P8-calibration*` output. **This document must not be edited after commit.** Any post-hoc clarifications belong in an `"Amendments"` section of `docs/progress/P8.md`.

## 1. Benchmark & Grid/Seed Sizing Rationale

- **Measured baseline runtime:** `pnpm tsx scripts/simulate.ts --seed 42 --scenario all` (`students=400, days=3`) completed in **`33.08s`** across the 3 Postgres+Redis domain scenarios (`hub-no-ai`, `hub-with-f4`, `peak-congestion`) plus `baseline-door` (`~11.0s` average per domain scenario).
- **Grid coarsening decision:**
  - Fine grid (`0.05` step): `T_WARN` in `0.20..0.60` (9 values) × `T_REDIRECT` in `0.45..0.90` (10 values) subject to `T_REDIRECT >= T_WARN + 0.05` yields **80 cells**. At `~11s` per run, even `5` calibration seeds (`400` runs) would require `~73 minutes`, exceeding the `~45 minute` sweep ceiling.
  - Per the pre-registration fallback rule, the sweep grid step is coarsened to **`0.10`**:
    - `T_WARN` ∈ `{0.20, 0.30, 0.40, 0.50, 0.60}`
    - `T_REDIRECT` ∈ `{0.45, 0.55, 0.65, 0.75, 0.85}`
    - Filter: `T_REDIRECT >= T_WARN + 0.05` → **22 grid cells**.
- **Seed count selection (`{20, 10, 5}`):**
  - `20` seeds × `22` cells = `440` runs (`~81 min`, exceeds 45 min).
  - `10` seeds × `22` cells = `220` runs + `10` `hub-no-ai` runs (`~42–46 min`, risks exceeding 45 min).
  - **`5` calibration seeds** × `22` cells = `110` `hub-with-f4` runs + `5` `hub-no-ai` runs (`~21 minutes`, safely within the `~45 minute` budget).
- **Disjoint seed sets:**
  - **Unit/sanity seeds (reserved, not in calibration/held-out):** `7, 11, 22, 33, 42, 44, 55, 1001`.
  - **Calibration seeds (`N = 5`):** `[101, 102, 103, 104, 105]`.
  - **Held-out evaluation seeds (`N = 10`):** `[201, 202, 203, 204, 205, 206, 207, 208, 209, 210]`.
  - Scenario scale for calibration and held-out: `students = 400`, `days = 3`, default behavior assumptions in `apps/api/src/sim/model.ts`.

## 2. Objective, Hard Constraints & Tie-Break Rule

- **Primary objective:** Minimize mean `hub-with-f4` `failedRate` (`failed_pickup / (picked_up + failed_pickup)`) across the calibration seed set `[101..105]`.
- **Feasibility caps (hard constraints, evaluated as mean across the calibration seed set; never relaxed):**
  1. `mean(false_redirect_share) <= 0.20`
  2. `mean(redirectRate) <= 0.15`
- **Deterministic tie-break order** (among feasible cells with equal minimal mean `failedRate`):
  1. Lower mean `redirectRate`
  2. Higher `T_REDIRECT`
  3. Higher `T_WARN`
- **Infeasible grid rule:** If zero cells satisfy both feasibility caps on the calibration set, retain `DEFAULT_RISK_PARAMS` (`T_WARN = 0.35`, `T_REDIRECT = 0.65`) and do NOT relax the caps.

## 3. Held-Out Comparison & Update Criteria

1. Evaluate three configurations on held-out seeds `[201..210]`:
   - Current defaults (`T_WARN = 0.35`, `T_REDIRECT = 0.65`)
   - Chosen calibration cell (only if feasible on calibration seeds)
   - `hub-no-ai` (F4 scoring disabled)
2. Report mean, sample standard deviation, and 95% interval (`mean ± t * sd / sqrt(N)` or `1.96 * se` noted explicitly) for `failedRate`, `redirectRate`, `false_redirect_share`, and `b`, plus per-seed paired `failedRate` differences vs `hub-no-ai`.
3. Flag if the chosen cell lies on any boundary edge of the search grid (`T_WARN ∈ {0.20, 0.60}` or `T_REDIRECT ∈ {0.45, 0.85}`).
4. **Update rule for `DEFAULT_RISK_PARAMS`:** Update `T_WARN` and `T_REDIRECT` ONLY IF the chosen cell:
   - Strictly improves mean held-out `failedRate` relative to the current defaults (`0.35 / 0.65`), AND
   - Satisfies BOTH held-out feasibility caps (`mean(false_redirect_share) <= 0.20` and `mean(redirectRate) <= 0.15`).
   - Otherwise keep `0.35 / 0.65` unchanged. Risk weights `W` are fixed and not calibrated here.

## 4. What This Simulation Cannot Show

1. **Field validity:** Behavior parameters (`orderProbPerDay`, `arrivalMix`, `reliableShare`, `pFollowRedirect`, no-show probabilities) are synthetic `ASSUMPTION` values rather than measured campus observations.
2. **Feedback & behavioral adaptation:** Real students may learn from hold extensions or redirect alerts and alter arrival timing over weeks.
3. **Merchant & courier dynamics:** Restaurant prep variance, rider multi-order travel delays, weather, and traffic are not modelled (`MockSwiggyAdapter` zero-delay confirmations, deterministic `READY_DELAY_MIN = 2`).
4. **Door baseline causality:** `baseline-door` is a parametric statistical calculation (`f0`, `d`), not a competing agent-based door-delivery simulator.
5. **QR & hardware interactions:** Pickup token verification is replaced by direct `applyTransition("pickup")`, and network/camera failures or local-vs-WAN latencies are not modelled.
