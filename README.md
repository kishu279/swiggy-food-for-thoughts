# Campus Drop

Students order via Swiggy and pick up at a campus hub in a chosen time slot, with shared group live tracking, single-use QR pickup verification, and deterministic failure-prevention redirects.

## Local Development & Test Database

1. Copy `.env.example` to `.env` (already configured for local Docker defaults).
2. Start Postgres and Redis:
   ```bash
   docker compose up -d --wait
   ```
3. Apply migrations and seed the dev database (`campus_drop`):
   ```bash
   pnpm --filter @campus-drop/api exec prisma migrate dev
   pnpm --filter @campus-drop/api exec prisma db seed
   ```
4. Integration tests run against a **separate** database (`TEST_DATABASE_URL`, defaulting to `campus_drop_test`). `apps/api/vitest.config.ts` runs `apps/api/test/global-setup.ts`, which creates `campus_drop_test` if missing, runs `prisma migrate deploy` against `TEST_DATABASE_URL`, and truncates tables between tests—never touching the dev database.
5. Run all checks:
   ```bash
   pnpm check
   ```
