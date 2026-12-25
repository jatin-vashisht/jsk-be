# AGENTS.md: jsk-be (backend)

NestJS 11 modular monolith for the JSK Society CRM. Product/flows: the PRD; architecture
and decisions: the backend plan (both kept outside this repository, in the project's `docs/` folder); **progress, skipped items, assumptions: `docs/TRACKER.md`**.

## How we work
- **Test-driven.** Write the test first (unit `src/**/*.spec.ts`, end-to-end `test/**/*.test.ts`), see it
  fail, then implement. End-to-end tests use the real Postgres/Redis/Mailpit from `docker compose`
  (`npm run infra:up`) and the separate `jsk_crm_test` DB.
- **Module by module.** Finish a module against TRACKER §5 "Definition of done" before starting the next.
  Anything not built because of an open question goes into TRACKER §3 (Skipped) with an ID;
  any business rule we had to guess goes into TRACKER §4 (Assumptions).
- Before saying a module is done: `npm test`, `npm run typecheck`, `npm run build`, and call the real
  server with a seeded account.

## Rules
- **Config only from env** (`src/config/env.ts`, validated by zod). Never hard-code hosts, keys or
  providers; switching to EC2/Brevo/S3 must be a `.env` change. Add new variables to `.env.example`.
- **Module boundaries:** a module owns its `*.schema.ts` tables and exposes services; other modules
  call those services, not its tables. Exception: read-only reporting modules (dashboard, reports) may
  query across tables with SQL. All money movement will go through the Cash module's PostingService.
- **Money:** integer paise (`bigint` mode number) in fields named `...Paise`; rates in basis points.
  Never floats for money.
- **Dates:** `IsoDate` strings; "today" only from `Clock.today()` (Asia/Kolkata). Tests use `FixedClock`.
- **IDs:** UUID v7 (`common/ids.ts`); human numbers (`JSV-M-…`, `LN-YYYY-…`, `TXN-…`) are separate columns.
- **Errors:** throw `AppError(status, 'STABLE_CODE', 'Plain message', details?)`; the filter returns
  `{ code, message, fieldErrors?, details? }`.
- **Validation and docs:** request/response shapes are zod schemas wrapped with `createZodDto`
  (nestjs-zod), so validation and Swagger come from one definition.
- **Auth:** every route needs a session unless `@Public()`; use `@RequirePermissions('key')`. Permission
  keys and role defaults live in `modules/access/permissions.ts` (PRD §2.2).
- **Audit:** state changes write `AuditService.record()` inside the same DB transaction. The
  `audit_log` table rejects UPDATE/DELETE (trigger).
- **Migrations:** change a `*.schema.ts`, then `npm run db:generate -- --name <change>`; never edit an
  applied migration.
- Don't log secrets, OTPs, passwords or full Aadhaar/PAN.

## Commands
`npm run infra:up` · `npm run db:reset` · `npm run dev` · `npm test` · `npm run typecheck` ·
`npm run build` · Swagger at `http://localhost:4000/api/docs` · Mailpit at `http://localhost:8025`
