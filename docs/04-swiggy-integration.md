# 04 — Swiggy Integration

## 1. Principle

Swiggy is an **external dependency behind one interface**. The product must run fully on the mock adapter, and a real adapter can be swapped in without touching domain code.

Rules (enforced in review):
- Only `apps/api/src/swiggy/` may reference Swiggy types, URLs, tokens or SDKs.
- Domain and HTTP code depend on `SwiggyPort` only.
- Every Swiggy response is parsed with a zod schema before use.
- No capability is called "live" in any doc or demo unless it is marked `VERIFIED` below with evidence.

## 2. Capability matrix (the honest version)

Status values: `MOCKED` (works only in the mock), `TO VERIFY` (you need to confirm access and behaviour), `VERIFIED` (called for real, evidence attached), `OUT OF SCOPE`.

| Swiggy asset | Role in Campus Drop | Port method | Status | Evidence / next step |
|---|---|---|---|---|
| Swiggy Food: order placement | Source of the order that is routed to a hub | `placeOrder` | MOCKED | Verify whether an order API or MCP tool is available to you |
| Swiggy Food: restaurant catalog | Choose what to order | `getRestaurant` | MOCKED | Same as above |
| Restaurant partners | Prep timed to the slot start | `setPrepWindow` | MOCKED | Describe as a proposed contract, not a live feature |
| Delivery partners | One rider drops a batch at the hub | `requestBatchPickup` | MOCKED | Describe as a proposed dispatch rule |
| Student Rewards | Reward on-time group pickups | `grantReward` | MOCKED | Needs partner access; present as a proposed trigger |
| Swiggy MCP | Tool layer for status lookup and redirect | `SwiggyMcpAdapter` | TO VERIFY | Check current docs and your access before writing any code for it |
| Dineout | Cafe-as-hub idea | n/a | OUT OF SCOPE | Backlog |

When you present this, say plainly which rows are mocked. A clean boundary plus an honest matrix is stronger than a claimed integration that cannot be reproduced.

## 3. Port interface (contract)

```ts
// apps/api/src/swiggy/port.ts
export interface SwiggyPort {
  getRestaurant(id: string): Promise<Restaurant>;
  placeOrder(input: PlaceOrderInput): Promise<PlaceOrderResult>;      // returns swiggyOrderRef
  setPrepWindow(orderRef: string, readyBy: Date): Promise<void>;
  requestBatchPickup(input: BatchPickupInput): Promise<BatchPickupResult>;
  grantReward(input: RewardInput): Promise<RewardResult>;
}
```

All input and output types are zod-inferred from `packages/shared/src/schemas/swiggy.ts`.
Errors: the adapter throws `DomainError` with codes `SWIGGY_UNAVAILABLE`, `SWIGGY_REJECTED`, `SWIGGY_TIMEOUT`. Callers never see raw vendor errors.

## 4. Adapters

**`MockSwiggyAdapter` (default, `SWIGGY_ADAPTER=mock`)**
- Deterministic: refs derived from a counter or the injected RNG
- Supports failure injection (`failNext('placeOrder')`) so `T-API-04` can run
- Simulated latency from an injected value, never from real sleeps in tests

**`SwiggyMcpAdapter` (`SWIGGY_ADAPTER=mcp`, optional)**
- Do not start this until the `TO VERIFY` row is resolved. Record in this file: what you connected to, which tools exist, what they return.
- Map only the methods the real tools can support; leave the rest throwing `NOT_SUPPORTED` and keep using the mock for those via a composite adapter.
- Contract tests: run the same test suite against both adapters. If a method is unsupported, the test is skipped with an explicit reason, not deleted.

## 5. How each feature touches Swiggy

| Feature | Swiggy touchpoint | Behaviour on adapter failure |
|---|---|---|
| F1 pickup point | `placeOrder` at order creation | Order is not created; slot counter is rolled back |
| F3 delivery window | `setPrepWindow` with `slot.startsAt` minus prep margin | Log and continue; order stays valid |
| F2 group tracking | `requestBatchPickup` once per `(hub, slot)` batch | Retry with backoff; the batch stays `ASSIGNED` until resolved |
| F4 redirect | None required; may use status lookup if MCP is verified | Rules engine runs without it |
| Rewards | `grantReward` on `PICKED_UP` with group size at or above threshold | Queue and retry; never block pickup |

## 6. Verification checklist before any "live" claim

- [ ] I have credentials or access to the real capability
- [ ] I called it from the adapter and captured the raw response in `docs/evidence.md`
- [ ] The adapter's zod schema parses that response
- [ ] The contract test passes against the real adapter
- [ ] The matrix row is changed to `VERIFIED` with the evidence reference
