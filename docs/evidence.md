# Evidence Log

> **Owner:** Project team. Keep quantitative impact-model cells blank until exact rate/cost data (`n >= 50` survey, rider logs, or benchmarks) are collected. Early pilot findings (`n = 7`) are recorded under **Survey Verdict** below without promoting `ASSUMPTION`/`SIMULATED` model inputs to `MEASURED`.

## Real measurements & benchmarks

| Input | Value | Tag | Source | n | Date |
|---|---|---|---|---|---|
| `N` (campus orders per month) | | | | | |
| `a` (hub pickup share) | | | | | |
| `f0` (baseline door handoff problem rate) | | | | | |
| `d` (rider minutes per door-style stop) | | | | | |
| `h` (rider minutes per hub drop) | | | | | |
| `r` (rider cost per hour, ₹) | | | | | |
| `cf` (cost per failed delivery, ₹) | | | | | |
| `tf` (support tickets per failure) | | | | | |
| `cs` (cost per support ticket, ₹) | | | | | |
| `g` (group order share) | | | | | |
| `ΔAOV` (group order value lift, ₹) | | | | | |
| `tr` (platform take rate) | | | | | |
| `Δrep` (repeat-order uplift) | | | | | |

## Real campus data

| Hub ID | Display name | Approx lat | Approx lng | Slot windows (Asia/Kolkata) | Meal peaks | Source |
|---|---|---|---|---|---|---|
| `hub-gate` | Main hostel gate | | | 12:30-14:30, 19:30-21:30 (20-min, cap 8, ASSUMPTION) | Lunch / Dinner (ASSUMPTION) | Hub name: survey, Dec 2026; slot windows: ASSUMPTION |
| `hub-hostel` | Hostel reception / security desk | | | 12:30-14:30, 19:30-21:30 (20-min, cap 8, ASSUMPTION) | Lunch / Dinner (ASSUMPTION) | Hub name: survey, Dec 2026; slot windows: ASSUMPTION |
| `hub-library` | Hostel block lobby | | | 12:30-14:30, 19:30-21:30 (20-min, cap 8, ASSUMPTION) | Lunch / Dinner (ASSUMPTION) | Hub name: survey, Dec 2026; slot windows: ASSUMPTION |

---

## Survey Verdict — Campus Food 1 (CV Raman Global University, `n = 7` hostel responses)

- **Source:** Google Sheet [`Campus Food 1` (`Form responses 1`)](https://docs.google.com/spreadsheets/d/1rlZHUVxjL6vfc_b_xFhB8EepfFh-yqoRa25XDRfEGKc/edit?resourcekey=&gid=60533496#gid=60533496), collected `2026-12-03` to `2026-12-04`.
- **Sample Funnel:** `13` total submissions → `1` declined consent → `5` non-hostel CGU students screened out → **`n = 7` eligible on-campus hostel residents** (`3` fourth-year, `3` third-year, `1` second-year; all in college-managed hostels).

### Overall Verdict

1. **Impact Model Readiness (`docs/05-impact-model.md`): NOT YET `MEASURED` (keep `ASSUMPTION` / `SIMULATED`).**  
   With `n = 7` eligible respondents (below the `n >= 50` target in `docs/03-testing-and-validation.md` §6) and ordinal frequency ranges (`"1–2 times/week"`, `"2–3 times"`, multi-select outcomes) instead of exact per-order failure denominators, this dataset **cannot** replace `N`, `a`, `f0`, `d`, `h`, `g`, `ΔAOV`, or unit-cost inputs. In particular, whether real campus access/gate failure exceeds the P8 simulation's `~3.0%` break-even threshold remains **unverified quantitatively**.
2. **Problem & Feature Validation (Early Qualitative Signal from 7 CGU Hostel Students): STRONGLY DIRECTIONALLY SUPPORTED.**  
   All 7 hostel students surveyed already receive deliveries at shared external or desk points (never at room doors), and `5/7` experience recurring coordination friction, delays, and peer handoff workarounds that align directly with Campus Drop F1–F4.

### Observed Counts (`n = 7` eligible CGU hostel respondents)

| Signal | Observed Finding (`n = 7`) | Relevance to Campus Drop |
|---|---|---|
| Shared external handoff already normal (Q5) | `7/7` collect outside rooms: Main hostel gate (`2`), Hostel reception/security desk (`2`), Roadside outside gate (`2`), Block lobby/common area (`1`) | **F1:** Confirms last-yard stops at hubs/gates/desks already exist ad-hoc |
| Recurring coordination calls & delays (Q8, Q10) | `5/7` report riders call/message `Often` (`3`) or `Almost every order` (`2`); `5/7` had `>= 2–3` delays in 30 days (`2` had `>5`, `1` had `4–5`, `2` had `2–3`, `1` `Never`, `1` couldn't recall) | **F1 / F3:** High handoff coordination overhead on existing drops |
| Rider wait duration (Q7) | Of `4` reporting durations: `6–10 min` (`2`), `>10 min` (`1`), `<2 min` (`1`); remaining `3` reported `It varies` / friend collects (`2`) | **F3 / Hold window:** Supports need for bounded hub handoff (`h` still needs rider measurement) |
| Primary friction drivers (Q9, multi-select) | Simultaneous student crowd (`4/7`), hostel entry rules/security checks (`4/7`), pickup point far from room (`4/7`), in class/lab/studying (`3/7`), gate navigation difficulty (`1/7`) | **F1 / `p_access`:** Gate rules & crowd bottlenecks occur at hostel/campus boundaries |
| Delay consequences (Q11, multi-select) | Cold food / quality drop (`7/7`), rider waits (`4/7`), someone else collects (`3/7`), difficulty finding rider (`2/7`), **cancelled / cannot hand over (`2/7`)**, rider leaves (`1/7`) | **Failures:** Confirms delays escalate into quality loss, wasted wait, and cancellations |
| Group ordering & peer rescue (Q4, Q12) | `6/7` order with friends/roommates (`4/7` weekly+); when unreachable, **`5/7` ask a friend/roommate to collect**, `3/7` ask rider to wait, `2/7` ask hostel security/reception | **F2 / F4 (`NOTIFY_GROUP_MEMBER` & `EXTEND_HOLD`):** Peer collection & wait requests are already the dominant coping mechanisms |
| Perceived difficulty & gate incident (Q13, Q14) | Difficulty scores `1..4` (`[1, 4, 2, 3, 4, 2, 3]`, mean `2.71`, median `3`). Row 14 incident: rain/waterlogging blocked main gate, back-gate pickup was disallowed, causing cancellation + lost refund | **F4 (`MOVE_TO_NEAREST_HUB`):** Direct real-world case where cross-gate redirect would have prevented an unrefunded failure |

### Gaps Still Required Before Presenting `MEASURED` Impact Claims

1. **Quantitative student survey (`n >= 50` completed hostel responses):** capture exact 30-day total orders and failed/cancelled orders so `f0` and `p_access` can be compared directly against the `~3.0%` break-even threshold.
2. **Rider & security-desk interviews (`3–5` participants, `docs/03` §6):** measure door-drop minutes (`d`), hub-drop duration (`h`), achievable batch size (`b`), and security/hub staffing constraints (`Ops_₹`).
3. **Campus topology (`## Real campus data` above):** confirm exact CGU hostel/gate hub names, coordinates (`lat`/`lng`), and real meal/slot windows for `P9` demo seeding.
