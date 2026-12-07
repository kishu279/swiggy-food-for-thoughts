# 05 — Impact Model

Purpose: estimate what Campus Drop changes, with every input tagged so a reader can see what is measured and what is guessed.

> **Status of the numbers below:** the worked example uses illustrative inputs, all tagged `ASSUMPTION`. Replace them with `MEASURED` or `BENCHMARK` values from `docs/evidence.md` before presenting. Do not present the example output as a result.

## 1. Inputs

| Symbol | Meaning | Example value | Tag | Source |
|---|---|---|---|---|
| `N` | Campus orders per month | 8,000 | ASSUMPTION | |
| `a` | Share of orders using hub pickup (adoption) | 0.40 | ASSUMPTION | |
| `f0` | Failed-handoff rate, door delivery (baseline) | 0.08 | ASSUMPTION | |
| `f1` | Failed-pickup rate with hub + F4 | 0.03 | ASSUMPTION | Calibrate from simulation, then check against survey |
| `d` | Rider minutes per door-style campus stop | 6 | ASSUMPTION | |
| `b` | Average orders per hub drop (batch size) | 4 | ASSUMPTION | From `hub-with-f4` simulation, then check with rider interviews |
| `h` | Rider minutes per hub drop | 5 | ASSUMPTION | |
| `r` | Rider cost per hour (₹) | 120 | ASSUMPTION | |
| `cf` | Cost per failed delivery: wasted food, re-delivery (₹) | 150 | ASSUMPTION | |
| `tf` | Support tickets per failure | 0.5 | ASSUMPTION | |
| `cs` | Cost per support ticket (₹) | 40 | ASSUMPTION | |
| `g` | Share of hub orders placed as group orders | 0.50 | ASSUMPTION | |
| `ΔAOV` | Average order value lift in group orders (₹) | 30 | ASSUMPTION | |
| `tr` | Platform take rate on that lift | 0.20 | ASSUMPTION | |
| `Δrep` | Repeat-order uplift among hub users (orders per month per user) | 0.0 | ASSUMPTION | Left at 0 until measured; do not claim a repeat uplift without evidence |

## 2. Formulas

```
H            = N * a                                   hub orders
F_avoided    = H * (f0 - f1)                           failed deliveries avoided
Rider_saved  = ( H*d  -  ceil(H/b) * h ) / 60          rider hours saved
Rider_₹      = Rider_saved * r
Failure_₹    = F_avoided * cf
Support_₹    = F_avoided * tf * cs
Group_₹      = (H * g) * ΔAOV * tr                     platform-side revenue effect
Repeat_₹     = H * Δrep * AOV * tr                     only if Δrep is MEASURED
Gross_₹      = Rider_₹ + Failure_₹ + Support_₹ + Group_₹ + Repeat_₹
Net_₹        = Gross_₹ - Ops_₹                         Ops_₹ = hub operations cost, ASSUMPTION until quoted
```

Notes:
- `f1` combines two effects: hub pickup (removes door-access failures) and F4 redirects (rescues likely no-shows). Report them separately: run `hub-no-ai` and `hub-with-f4` in the simulation and attribute the difference to F4.
- Count rider savings only for hub-mode orders.
- Group revenue is a platform-side effect and uses take rate, not gross order value.

## 3. Worked example (illustrative, all `ASSUMPTION`)

```
H           = 8,000 * 0.40                         = 3,200
F_avoided   = 3,200 * (0.08 - 0.03)                = 160
Door min    = 3,200 * 6                            = 19,200
Hub drops   = ceil(3,200 / 4)                      = 800
Hub min     = 800 * 5                              = 4,000
Rider_saved = (19,200 - 4,000) / 60                = 253.3 hours
Rider_₹     = 253.3 * 120                          = ₹30,400
Failure_₹   = 160 * 150                            = ₹24,000
Support_₹   = 160 * 0.5 * 40                       = ₹3,200
Group_₹     = (3,200 * 0.5) * 30 * 0.20            = ₹9,600
Repeat_₹    = 0 (no measured uplift)
Gross_₹     = 30,400 + 24,000 + 3,200 + 9,600      = ₹67,200 per month
```

Support tickets avoided: `160 * 0.5 = 80` per month.
Rider hours saved: about 253 per month.

## 4. Scenarios and sensitivity

Run low, base and high with these multipliers on the uncertain inputs (all tagged `ASSUMPTION`; other inputs held at base):
- `Low`: `a * 0.5`, `(f0 - f1) * 0.5`, `b * 0.75`, `ΔAOV * 0.5`
- `Base`: `× 1` on all inputs
- `High`: `min(a * 1.25, 1)`, `(f0 - f1) * 1.5`, `b * 1.25`, `ΔAOV * 1.5`

Fill the table with the output of `scripts/impact.ts`, not by hand.

| Scenario | `a` | `f0 - f1` | `b` | `ΔAOV` | Gross ₹/month |
|---|---|---|---|---|---|
| Low | | | | | |
| Base | | | | | |
| High | | | | | |

One-at-a-time sensitivity on `a`, `f0`, `b`, `ΔAOV`: vary each ±50%, hold others at base, and list which input moves `Gross_₹` most. That is the input worth measuring first.

## 5. `scripts/impact.ts` input format

The script reads the JSON block below (keep it in sync with the table above) and prints low/base/high plus the sensitivity table. Output is deterministic.

```json
{
  "N": 8000, "a": 0.40, "f0": 0.08, "f1": 0.03,
  "d": 6, "b": 4, "h": 5, "r": 120,
  "cf": 150, "tf": 0.5, "cs": 40,
  "g": 0.50, "dAOV": 30, "tr": 0.20,
  "dRep": 0.0, "AOV": 0, "opsCost": 0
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

## 7. Presentation checklist

- [ ] Every input row has a tag and source or reasoning
- [ ] The three headline numbers (failures avoided, rider hours saved, tickets avoided) are traceable to the script output
- [ ] The simulation is labelled as a simulation
- [ ] The top two sensitive inputs are named, with what you did or would do to measure them
- [ ] You state what is not in the model (hub operating cost if unquoted, rider acceptance, student adoption risk)
