# Campus Drop — Backlog (Out of Scope for P0–P9)

- Door pickup mode (`pickupMode: "DOOR"` on `POST /orders`)
- Time-based slot closure (`SLOT_CLOSED` rule)
- Dineout cafe-as-hub integration
- Periodic counter reconciliation (counters self-heal only at boot today)
- Group membership movement on order redirect (P6)
- Hub scoping for hub staff sessions
- Scan rate limiting on `POST /hub/scan`
- Student distance-to-hub location capture for risk scoring
- Automatic late-rescue redirect of `FAILED_PICKUP` orders in `runRiskTick`
