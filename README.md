# JSK Society CRM: backend (`jsk-be`)

API for the Jai Shri Vishnu Co-operative Thrift & Credit Society staff console
(frontend: [`../jsk-fe`](../jsk-fe)). NestJS 11 modular monolith · PostgreSQL 16 (Drizzle ORM) ·
Redis 7 · zod · Vitest. Plan and PRD: [`../docs`](../docs). Progress and skipped items:
[`docs/TRACKER.md`](docs/TRACKER.md).

## Run it locally

Needs Node 22.12+ and Docker Desktop.

```bash
cp .env.example .env          # defaults work as-is for local development
npm install
npm run infra:up              # Postgres, Redis, Mailpit in Docker (waits until healthy)
npm run db:reset              # create tables + test accounts + demo data (dev DB only)
npm run dev                   # API on http://localhost:4000/api/v1 (reloads on change)
```

- **API docs (Swagger):** http://localhost:4000/api/docs
- **Mailpit inbox** (emails the app sends locally): http://localhost:8025
- Stop the containers: `npm run infra:down` (data is kept; `db:reset` wipes the dev DB)

### Test accounts (created by `npm run db:seed`)
Password for all: `Jsk@12345` (`SEED_STAFF_PASSWORD`). OTP: **`123456`** while `OTP_PROVIDER=mock`.
Sign in with the username or the staff ID.

| Username | Staff ID | Role | Branch |
|---|---|---|---|
| `krishna.v` | STF-001 | Super Admin | Head Office |
| `priya.s` | STF-002 | Branch Manager | Head Office |
| `meena.k` | STF-004 | Cashier (Counter 1) | Head Office |
| `rahul.s` | STF-005 | Cashier (Counter 1) | Badli Branch |
| `neha.g` | STF-008 | Accountant | Head Office |
| `sunita.b` | STF-012 | Loan Officer | Head Office |
| `sandeep.r` | STF-007 | Recovery Agent | Field · North |
| `pooja.r` | STF-010 | Data Entry | Head Office |

(+ cashiers `manoj.t`, `vikram.s`, recovery agent `arvind.t`, and `ramesh.c` who is seeded as **disabled** to show that state.)
Seeded accounts have no login-hours limit so you can test at any time; accounts created through the API must pick one of the three presets.

New staff created through `POST /api/v1/staff` get a temporary password (in the response and emailed to Mailpit). After the OTP they must call `POST /api/v1/auth/password/change` before anything else works.

### Sign in from a terminal
```bash
curl -s -H 'Content-Type: application/json' -d '{"login":"krishna.v","password":"Jsk@12345"}' \
  http://localhost:4000/api/v1/auth/staff/login            # → { challengeId, ... }
curl -s -c jar.txt -H 'Content-Type: application/json' \
  -d '{"challengeId":"<id>","code":"123456"}' http://localhost:4000/api/v1/auth/staff/otp/verify
curl -s -b jar.txt http://localhost:4000/api/v1/dashboard/summary
```

## Tests (test-driven: write the test first)
```bash
npm test             # unit specs (src/**/*.spec.ts) + end-to-end tests (test/**/*.test.ts)
npm run typecheck
npm run build
```
End-to-end tests boot the real app against the real Postgres/Redis/Mailpit containers, using a
**separate database** (`jsk_crm_test`) that is wiped at the start of every run. Your dev data is never touched.

## Moving to other infrastructure = change `.env` only
Every host, credential and provider is read from the environment and validated at start-up
(`src/config/env.ts`). The app refuses to start with unsafe production settings (mock OTP, insecure cookies).

| Concern | Local (now) | Production (EC2 / AWS / Brevo) |
|---|---|---|
| Database | `DATABASE_URL=postgres://jsk:…@localhost:5432/jsk_crm` | the Postgres container on EC2 |
| Redis | `REDIS_URL=redis://localhost:6379/0` | the Redis container on EC2 |
| OTP | `OTP_PROVIDER=mock` (always 123456) | `OTP_PROVIDER=email` (random code by email) |
| Email | `SMTP_HOST=localhost SMTP_PORT=1025` (Mailpit) | `SMTP_HOST=smtp-relay.brevo.com SMTP_PORT=587 SMTP_USER/SMTP_PASSWORD` |
| Cookies | `COOKIE_SECURE=false` | `COOKIE_SECURE=true` (HTTPS) |
| CORS | `CORS_ORIGINS=http://localhost:3000` | `https://crm.<domain>` |

## Database changes
Each module owns its tables in `src/modules/<module>/<module>.schema.ts`.
```bash
npm run db:generate -- --name <what_changed>   # writes SQL to drizzle/ from the schema files
npm run db:migrate                             # applies it
```
Hand-written SQL (triggers etc.): `npx drizzle-kit generate --custom --name <name>`, then edit the file.

## Layout
```
src/
  main.ts, app.module.ts, app.setup.ts   bootstrap, global pipes/filters/guards, Swagger
  worker.ts        background worker (same modules, no HTTP): npm run worker
  config/          env schema (zod) — the only place settings are read
  common/          clock (business dates), dates, ids (UUID v7), money (rupees, audit diffs), csv, states, errors, auth decorators
  db/              Drizzle setup, migrator, seed (reference data, test staff, demo data)
  infra/           redis, mail (SMTP), queue (BullMQ: one queue, job schedulers, the worker), storage (S3 / S3Mock / local folder)
  modules/
    access/        roles, permission keys, role defaults, effective permissions
    auth/          staff login, OTP (mock/email), sessions, guards, known devices + new-device alerts
    audit/         append-only audit log; Audit Log screen API (actions in words, filters, CSV)
    dashboard/     dashboard read model (6 endpoints)
    staff/         staff accounts (17 endpoints), temporary passwords, login hours, drafts;
                   "Your account" /me (profile, security, signed-in devices, notification choices)
    settings/      society settings, daily limit rules, branches; SocietyPolicy (read side for other modules)
    members/       register, list, profile, edit + history, KYC check, committee decision, deactivation checks
    approvals/     step-up approval codes (to the approver's email, bound to action + record + amount)
    cash/          ledger (chart of accounts, journal), PostingService (the only way money moves), counter deposits/withdrawals,
                   transactions register, receipt reprint, countersign of large withdrawals, reversals
    accounts/      open SB/RD/FD, account details, Deposits screen, passbook (from the ledger)
    limits/        daily work limits: usage inside each posting, top-ups (approval code per batch), requests, history
    loans/         applications, guarantor checks and liens, approval, issue, EMIs, closure / foreclosure, repayments, guarantors, recovery
    daybook/       day book (vouchers, cash position, totals by head), cash count → approval → day closed (DayLock in every posting), reopen
    notifications/ outbox (Notify.emit in the same transaction), dispatcher → in-app bell + email per preferences, daily jobs (overdue scan + letters, summaries)
    files/         uploads through the API (size + real type), member / loan / staff documents, link-on-save, KYC view audit, clean-up
    reports/       report library (16), CSV reports from the ledger and registers stored in S3 exports/, export history, audit of every export
    search/        global search (members, loans, transactions, accounts), scoped by permission
    helpdesk/      tickets: raise, replies, status by the super admin, notifications both ways
    health/
drizzle/           SQL migrations
test/              end-to-end tests + helpers (app, db reset, staff sign-in, data factories)
docker-compose.yml Postgres, Redis, Mailpit, S3Mock (local S3)
```

## API conventions
- Base path `/api/v1`; JSON only; session cookie `jsk_sid` (HttpOnly, SameSite=Lax).
- Money: integer **paise** in fields ending `Paise`. Rates: basis points (`1200` = 12%). Dates: `YYYY-MM-DD` (Asia/Kolkata).
- Errors: `{ "code": "STABLE_CODE", "message": "Plain English", "fieldErrors"?: {...}, "details"?: {...} }`.
- Every route needs a session unless marked `@Public()`; permissions via `@RequirePermissions('key')`.
