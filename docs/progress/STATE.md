# Campus Drop — Progress State

- **Current phase:** P3 complete (merged to `develop`); ready for P4 on `"go P4"`.
- **Branch:** `develop`
- **Last commit:** P3 merge to `develop`
- **Next task:** Wait for `"go P4"`, then cut `phase/p4-groups-realtime` from `develop` and implement auto-grouping on `(hubId, slotId)`, `POST /groups/:id/join`, `GET /groups/:id`, Socket.io server with Redis adapter + room auth, `order.status`/`group.updated` emissions, and Vite student tracking screen.
- **Open decisions / blockers:** None (`D-001`..`D-007` logged in `docs/decisions.md`).
