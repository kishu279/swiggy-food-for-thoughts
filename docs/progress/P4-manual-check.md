# P4 Manual Check — Two-Browser Live Tracking

## Prerequisites

1. Start Postgres and Redis: `docker compose up -d`
2. Apply migrations and seed: `pnpm --filter @campus-drop/api exec prisma migrate deploy && pnpm --filter @campus-drop/api exec prisma db seed`
3. Start API in terminal 1: `pnpm --filter @campus-drop/api exec tsx --env-file=../../.env src/index.ts`
4. Start Web in terminal 2: `pnpm --filter @campus-drop/web exec vite`

## Steps

1. Open Browser A at `http://localhost:5173/`, sign in as **Student** (`stu-1`), and place an order at `hub-main` for the first slot. Note the `/orders/<id1>` tracking URL and Group ID.
2. Open Browser B (incognito) at `http://localhost:5173/`, sign in as **Student** (`stu-2`), and place an order at the same `hub-main` and same slot.
3. **Expected in Browser A:** `Members` increments from `1` to `2` live via `group.updated` without reloading.
4. In either browser, click **Opt in to shared tracking**.
   **Expected:** `Shared tracking opted-in` increments to `1`.
5. Trigger dispatch as `hub` via curl (using a hub session cookie from `POST /auth/demo` with `{"role":"hub"}`):
   `POST /dispatch/slots/<slotId>/assign` with `{"riderId":"rider-1"}`.
6. **Expected in both Browser A and Browser B:** Order status updates live to `ASSIGNED` and Group status updates live to `ASSIGNED`.
