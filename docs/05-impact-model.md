# 05 — Impact Model

Purpose: estimate what Campus Drop changes, with every input tagged so a reader can see what is measured and what is guessed.

> **Headline finding (simulation-derived, not field-measured):** **Hub pickup reduces failures only if more than about 3.0% of door deliveries fail for access reasons** (`p_access > 0.0300` vs `hub-with-f4` defaults `0.35 / 0.65`; `p_access > 0.0374` vs `hub-no-ai`; `p_access > 0.0288` vs `hub-with-f4` at `(0.20, 0.85)`, linear interpolation on held-out seeds `201..210`). When `p_access = 0` (`f0 = 0.063558`), door delivery fails less often than hub pickup (`0.094147` default, `0.101399` no-AI) because student lateness does not trigger a failed drop on door orders (the rider can call the student), whereas late students can miss finite hub hold windows.
>
> **Status of the numbers below:** `docs/evidence.md` currently contains zero `MEASURED` or `BENCHMARK` rows. Simulated operational rates (`f0`, `f1`, `b`, `redirectRate`) come from `apps/api/src/sim/` (`SIMULATED`, seeds `201..210`, `p_access = 0.04` `ASSUMPTION`); economic and demand parameters remain `ASSUMPTION`. Under the assumed model, F4's failure reduction comes from **extending holds**, and **redirects add nothing at any tested threshold** (`§3.3`).

## 1. Inputs

| Symbol | Meaning | Value | Tag | Source |
|---|---|---|---|---|
| `N` | Campus orders per month | 8,000 | ASSUMPTION | Placeholder campus volume (`docs/evidence.md` empty) |
| `a` | Share of orders using hub pickup (adoption) | 0.40 | ASSUMPTION | Target adoption pending survey (`docs/evidence.md`) |
| `f0` | Failed-handoff rate, door delivery (baseline) | 0.104 | SIMULATED | `baseline-door` scenario, held-out seeds `201..210` (`n=10`), `DOOR_ACCESS_FAIL_PROB = 0.04` (`ASSUMPTION`); excludes student lateness |
| `f1` | Failed-pickup rate with hub + F4 | 0.094147 | SIMULATED | `hub-with-f4` scenario, product defaults (`T_WARN=0.35, T_REDIRECT=0.65`, AI off), held-out seeds `201..210` (`n=10`). Edge cell `(0.20, 0.85)` gives `0.092933` (`simulation-optimal under the assumed model; not adopted as product default`) |
| `d` | Rider minutes per door-style campus stop | 6 | ASSUMPTION | Campus door-drop time pending rider interviews (`docs/evidence.md`) |
| `b` | Average orders per hub drop (batch size) | 2.44966 | SIMULATED | `hub-with-f4` scenario (`0.35 / 0.65`), held-out seeds `201..210` (`n=10`) |
| `redirectRate` | Share of hub orders redirected across hubs | 0.004223 | SIMULATED | `hub-with-f4` scenario (`0.35 / 0.65`), held-out seeds `201..210` (`n=10`) |
| `h` | Rider minutes per hub drop (also extra drop per redirect) | 5 | ASSUMPTION | Hub handoff duration pending rider interviews (`docs/evidence.md`) |
| `r` | Rider cost per hour (₹) | 120 | ASSUMPTION | Fleet cost assumption pending operational data |
| `cf` | Cost per failed delivery: wasted food, re-delivery (₹) | 150 | ASSUMPTION | Failure unit cost assumption pending Swiggy data |
| `tf` | Support tickets per failure | 0.5 | ASSUMPTION | Support contact ratio assumption |
| `cs` | Cost per support ticket (₹) | 40 | ASSUMPTION | Ticket handling cost assumption |
| `g` | Share of hub orders placed as group orders | 0.50 | ASSUMPTION | Social/cohort order share pending survey |
| `ΔAOV` | Average order value lift in group orders (₹) | 30 | ASSUMPTION | Basket uplift assumption |
| `tr` | Platform take rate on that lift | 0.20 | ASSUMPTION | Marketplace commission assumption |
| `Δrep` | Repeat-order uplift among hub users (orders per month per user) | 0.0 | ASSUMPTION | Left at 0 until measured; do not claim a repeat uplift without evidence |
| `AOV` | Average order value for repeat uplift (₹) | 0 | ASSUMPTION | Left at 0 while `Δrep = 0` |
| `Ops_₹` | Hub operations cost per month (₹) | 0 | ASSUMPTION | Unquoted hub staffing/space cost; `Net_₹` assumes 0 until quoted |

## 2. Formulas

```
H            = N * a                                   hub orders
F_avoided    = H * (f0 - f1)                           failed deliveries avoided (negative if f1 > f0)
R            = H * redirectRate                        redirected orders requiring an extra hub drop
Rider_saved  = ( H*d - ceil(H/b)*h - R*h ) / 60        net rider hours saved (after redirect drops)
Rider_₹      = Rider_saved * r
Failure_₹    = F_avoided * cf
Support_₹    = F_avoided * tf * cs
Group_₹      = (H * g) * ΔAOV * tr                     platform-side revenue effect
Repeat_₹     = H * Δrep * AOV * tr                     only if Δrep is MEASURED
Gross_₹      = Rider_₹ + Failure_₹ + Support_₹ + Group_₹ + Repeat_₹
Net_₹        = Gross_₹ - Ops_₹                         Ops_₹ = hub operations cost, ASSUMPTION until quoted
```

Notes:
- `baseline-door` models door failure as `accessDraw < DOOR_ACCESS_FAIL_PROB` OR latent `noShow`; student arrival delay is NOT a door failure because riders call the student on door drops.
- `f1` combines hub pickup mechanics and F4 actions (`EXTEND_HOLD`, `NOTIFY_GROUP_MEMBER`, `MOVE_TO_NEAREST_HUB`). `R * h` charges one extra hub drop (`h` minutes) for every redirected order (`redirectRate * H`).
- Count rider savings only for hub-mode orders.
- Group revenue is a platform-side effect and uses take rate, not gross order value.

## 3. Simulation Findings & Illustrative Worked Example

*(Reference check: the original illustrative template fixture `N=8000, a=0.40, f0=0.08, f1=0.03, b=4` yielding `H=3200, F_avoided=160, 253.3h, Gross ₹67,200` is verified as a deterministic unit fixture in `T-IM-01` inside `scripts/impact-core.test.ts`.)*

### 3.1 Door Access Failure Break-Even Sweep (`docs/progress/evidence/P8-door-breakeven.csv`)

Evaluated on the 10 held-out seeds (`201..210`, common random numbers) across `DOOR_ACCESS_FAIL_PROB ∈ {0, 0.02, 0.04, 0.06, 0.08, 0.12}`:

| `p_access` (`ASSUMPTION`) | Door `failedRate` mean (`f0`) | Door SD | `hub-no-ai` mean | `hub-with-f4` default (`0.35 / 0.65`) | `hub-with-f4` (`0.20 / 0.85`) | Door − F4 default |
|---|---|---|---|---|---|---|
| 0.00 | 0.063558 | 0.009338 | 0.101399 | 0.094147 | 0.092933 | -0.030589 |
| 0.02 | 0.084216 | 0.009534 | 0.101399 | 0.094147 | 0.092933 | -0.009931 |
| 0.04 | 0.104000 | 0.011885 | 0.101399 | 0.094147 | 0.092933 | +0.009853 |
| 0.06 | 0.122566 | 0.015094 | 0.101399 | 0.094147 | 0.092933 | +0.028419 |
| 0.08 | 0.139385 | 0.018107 | 0.101399 | 0.094147 | 0.092933 | +0.045238 |
| 0.12 | 0.176476 | 0.019631 | 0.101399 | 0.094147 | 0.092933 | +0.082329 |

- **Linear-interpolation break-even (`[0.02, 0.04]` bracket):** `p_access = 0.037371` vs `hub-no-ai`, `p_access = 0.030039` vs `hub-with-f4` defaults `(0.35, 0.65)`, and `p_access = 0.028812` vs `(0.20, 0.85)`.

### 3.2 Calibration & Held-Out Comparison (`docs/progress/evidence/P8-calibration.json`)

- **Calibration grid (seeds `101..105`, 22 cells at `0.10` step):** `hub-no-ai` mean `failedRate` = `0.112168`. The lowest-failure feasible cell meeting pre-registered caps (`falseRedirectShare <= 0.20`, `redirectRate <= 0.15`) was `(T_WARN = 0.20, T_REDIRECT = 0.85)` with `failedRate mean = 0.098933` (`sd = 0.018962`, `redirectRate = 0`, `falseRedirectShare = 0`, on grid edge `T_WARN = 0.20`).
- **Status of `(0.20, 0.85)`:** **`simulation-optimal under the assumed model; not adopted as product default`** (`D-025`). Keeping `T_REDIRECT = 0.85` makes redirects unreachable for students without prior history (`maxScore = 0.55 + 0.20 = 0.75`), and the held-out difference over `(0.35, 0.65)` is indistinguishable from noise:
  - Held-out (`201..210`, `n=10`): `hub-no-ai` = `0.101399` (`sd = 0.016702`); `hub-with-f4` defaults `(0.35, 0.65)` = `0.094147` (`sd = 0.014135`, `redirectRate = 0.004223`, `falseRedirectShare = 0.04`, `b = 2.44966`, paired vs no-AI = `-0.007252`); `hub-with-f4` chosen `(0.20, 0.85)` = `0.092933` (`sd = 0.014016`, `redirectRate = 0`, `falseRedirectShare = 0`, `b = 2.48056`, paired vs no-AI = `-0.008466`).
  - **Paired difference (`chosen 0.20/0.85` minus `defaults 0.35/0.65`, `201..210`):** 7 of 10 seeds tied at `0`; `mean = -0.001214`, `sd = 0.002397`, `se = 0.000758`, 95% z-CI `[-0.002700, 0.000271]`, 95% t-CI `[-0.002929, 0.000500]`.

### 3.3 Exploratory Hold-Extension Control (`docs/progress/evidence/P8-hold-control.csv`)

> **EXPLORATORY (NOT PRE-REGISTERED):** To isolate whether risk scoring adds value beyond simply giving late students longer holds without scoring (`hub-no-ai` with static hold extensions capped at `MAX_HOLD_MINUTES = 30`), we evaluated `hub-longer-hold-+10` (25 min past `slot.endsAt`) and `hub-longer-hold-+15` (30 min past `slot.endsAt`) on held-out seeds `201..210`:

| Variant (`hub-no-ai` + static hold) | Hold after slot end | `failedRate` mean (`sd`) | Paired vs `hub-no-ai` | Paired vs `F4 defaults` (SE, 95% z-CI) | Paired vs `F4 chosen` (SE, 95% z-CI) |
|---|---|---|---|---|---|
| `hub-longer-hold-+10` | 25 min | 0.085062 (0.013135) | -0.016337 | -0.009086 (`se=0.001166`, `[-0.011372, -0.006799]`) | -0.007871 (`se=0.001056`, `[-0.009941, -0.005802]`) |
| `hub-longer-hold-+15` | 30 min | 0.077387 (0.012512) | -0.024012 | -0.016760 (`se=0.001412`, `[-0.019528, -0.013993]`) | -0.015546 (`se=0.001250`, `[-0.017995, -0.013096]`) |

**Conclusion:** Under the assumed model, F4's benefit comes **entirely from extending holds**, while **redirects add nothing at any tested threshold** (`0` redirects at the simulation-optimal cell; `hub-longer-hold-+10` and `+15` strictly beat both risk-scored F4 variants on all 10 held-out seeds because upfront hold extension applies without waiting for risk scores to cross `T_WARN`). Risk scoring does **not** add failure-reduction value beyond holding orders longer in this model; its operational role is gating scarce hold extensions, groupmate nudges, and rare hub redirects when unconditional `+15` minute holds would overload hub storage.

### 3.4 Model Sensitivity (`docs/progress/evidence/P8-model-sensitivity.csv`)

Across `lateTailMult ∈ {0.5, 1.0, 1.5}` × `pFollowMult ∈ {0.5, 1.0, 1.5}` on seeds `301..305` at `(0.20, 0.85)`, failure reduction survives (`3.91%`, `9.86%`, and `11.23%` relative reduction vs `hub-no-ai`), driven exclusively by **extended holds** (`redirectRate = 0`, invariant to `pFollowMult`). As shown by the exploratory **hold-extension control** (`§3.3`), static hold extensions achieve equal or larger reductions without risk scoring.

## 4. Scenarios and sensitivity

Run low, base and high with these multipliers on the uncertain inputs (other inputs held at base):
- `Low`: `a * 0.5`, `(f0 - f1) * 0.5`, `b * 0.75`, `ΔAOV * 0.5`
- `Base`: `× 1` on all inputs
- `High`: `min(a * 1.25, 1)`, `(f0 - f1) * 1.5`, `b * 1.25`, `ΔAOV * 1.5`

<!-- impact:begin -->

| Scenario | `a` | `f0 - f1` | `b` | `ΔAOV` | H | F_avoided | Rider h saved (net) | Rider ₹ | Failure ₹ | Support ₹ | Group ₹ | Repeat ₹ | Gross ₹/month | Net ₹/month |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Low | 0.2 | 0.0049 | 1.8372 | 15 | 1600 | 7.9 | 86.9 | ₹10,422 | ₹1,182 | ₹158 | ₹2,400 | ₹0 | ₹14,162 | ops cost not modelled |
| Base | 0.4 | 0.0099 | 2.4497 | 30 | 3200 | 31.5 | 210.0 | ₹25,195 | ₹4,729 | ₹631 | ₹9,600 | ₹0 | ₹40,155 | ops cost not modelled |
| High | 0.5 | 0.0148 | 3.0621 | 45 | 4000 | 59.1 | 289.7 | ₹34,761 | ₹8,868 | ₹1,182 | ₹18,000 | ₹0 | ₹62,811 | ops cost not modelled |

Top two sensitive inputs (±50% on Gross_₹): **f0**, **a**

| Input | Base | -50% | +50% | Gross ₹ (-50%) | Gross ₹ (+50%) | Swing ₹ |
|---|---|---|---|---|---|---|
| `f0` | 0.104 | 0.052 | 0.156 | ₹11,867 | ₹68,443 | ₹56,576 |
| `a` | 0.4 | 0.2 | 0.6000000000000001 | ₹20,072 | ₹60,237 | ₹40,165 |
| `b` | 2.44966 | 1.22483 | 3.6744900000000005 | ₹27,095 | ₹44,515 | ₹17,420 |
| `dAOV` | 30 | 15 | 45 | ₹35,355 | ₹44,955 | ₹9,600 |

<!-- impact:end -->

One-at-a-time sensitivity on `a`, `f0`, `b`, `ΔAOV`: vary each ±50%, hold others at base. **Top two inputs:** `f0` (swing ₹56,576) and `a` (swing ₹40,165) — measure `f0` first via rider drop-failure logs and student interviews (`p_access = 1 - (1 - f0)/(1 - noShowFloor)`), then survey student hub-pickup adoption `a` (`docs/03` §6 -> `docs/evidence.md`).

## 5. `scripts/impact.ts` input format

The script reads the JSON block below (keep it in sync with the table above) and prints low/base/high plus the sensitivity table. Output is deterministic.

```json
{
  "N": 8000,
  "a": 0.4,
  "f0": 0.104,
  "f1": 0.094147,
  "d": 6,
  "b": 2.44966,
  "h": 5,
  "r": 120,
  "cf": 150,
  "tf": 0.5,
  "cs": 40,
  "g": 0.5,
  "dAOV": 30,
  "tr": 0.2,
  "dRep": 0.0,
  "AOV": 0,
  "opsCost": 0,
  "redirectRate": 0.004223
}
```

## 6. Metric definitions (what P7 must emit)

| Event | Emitted when | `dedupeKey` | Used for |
|---|---|---|---|
| `order_created` | Order reaches `CONFIRMED` | `order_created:{orderId}` | `N` |
| `slot_booked` | Booking succeeds | `slot_booked:{orderId}` | Capacity and congestion |
| `pickup_success` | `READY → PICKED_UP` | `pickup_success:{orderId}` | Success rate |
| `failed_pickup` | `READY → FAILED_PICKUP` | `failed_pickup:{orderId}` | `f1` |
| `redirect_saved` | At `PICKED_UP`, only if the order has a `Redirect` row | `redirect_saved:{orderId}` | F4 attribution |
| `rider_wait_seconds` | Once per group: first `AT_HUB` transition to first member reaching `READY` (`valueNum` seconds) | `rider_wait:{groupId}` | `h` sanity check |
| `door_equivalent_stop` | Once per completed (`PICKED_UP`) hub-mode order | `door_stop:{orderId}` | Counterfactual door minutes `H * d` |

## 7. What the simulation cannot tell you

- **Real door access failure probability (`DOOR_ACCESS_FAIL_PROB`):** whether actual campus door drops fail more than the ~3.0% break-even threshold can only be learned from student surveys and rider logs (`docs/evidence.md`).
- **Hub physical capacity and hold-time cost (`Ops_₹`):** extending holds reduces failures in the sim, but real campus hubs have finite shelf space and staff hours that static hold extensions consume.
- **Student behavior and willingness to walk:** `pFollowRedirect`, arrival delay distributions, hub vs. door adoption `a`, and group-order lift `ΔAOV` are all `ASSUMPTION` until field studies populate `docs/evidence.md`.
- **Behavioral feedback loops and Swiggy dispatch latency:** real rider batching (`b`), kitchen readiness skew, and notification response rates are outside the synthetic world model.

## 8. Presentation checklist

- [x] Every input row has a tag and source or reasoning
- [x] Headline numbers are traceable to `pnpm impact` and `apps/api/src/sim/` output
- [x] The simulation is labelled `SIMULATED` and bounded by break-even + control caveats
- [ ] Replace `ASSUMPTION` rows with `MEASURED`/`BENCHMARK` entries from `docs/evidence.md` before external presentation
- [x] State what is not in the model (real `p_access`, hub operating cost `Ops_₹`, rider acceptance, student adoption risk)
