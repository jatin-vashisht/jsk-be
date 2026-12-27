# JSK Society CRM: backend (`jsk-be`)

API for the staff console of the Jai Shri Vishnu Co-operative Thrift & Credit Society: members,
deposits, counter cash, loans, day book and day end, notifications, documents, reports, audit log
and help desk.

NestJS 11 modular monolith · PostgreSQL 16 (Drizzle ORM) · Redis 7 + BullMQ · zod · Vitest.
The frontend (Next.js) is a separate repository: [jatin-vashisht/JSKCRM](https://github.com/jatin-vashisht/JSKCRM)
(private, branch `backend-integration`).

## Run it locally

### 1. Install the prerequisites

| Tool | Version | Check with |
|---|---|---|
| [Node.js](https://nodejs.org) | 22.12 or newer (npm comes with it) | `node -v` |
| npm | 11 or newer. Node 22 comes with npm 10, which refuses this lock file ("Missing: chokidar@4.0.3 from lock file"): run `npm install -g npm@11` once | `npm -v` |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | any recent version, **running** | `docker compose version` |
| Git | any | `git --version` |

Docker runs Postgres, Redis, a local email inbox and a local S3 for you; nothing else needs installing.
These ports must be free on your machine: **4000** (API), **5432** (Postgres), **6379** (Redis),
**1025 / 8025** (Mailpit), **9090** (S3Mock). If one is taken, see [Troubleshooting](#troubleshooting).

### 2. Clone and configure

```bash
git clone https://github.com/jatin-vashisht/jsk-be.git
cd jsk-be
cp .env.example .env      # Windows PowerShell: Copy-Item .env.example .env
npm install
```

The defaults in `.env` work as they are for local development. You don't need any AWS, email or
other accounts to run locally.

### 3. Start the local services (Docker)

```bash
npm run infra:up
```

This starts four containers and waits until all are healthy. The first run downloads the images,
which takes a few minutes.

| Container | What it's for | Address |
|---|---|---|
| Postgres 16 | the database (`jsk_crm`) and a separate test database (`jsk_crm_test`) | `localhost:5432` |
| Redis 7 | background job queue | `localhost:6379` |
| Mailpit | catches every email the app sends, so nothing leaves your machine | inbox at http://localhost:8025 |
| S3Mock | stands in for Amazon S3 (uploads and report exports) | `http://localhost:9090` |

### 4. Create the tables and demo data

```bash
npm run db:reset
```

This drops everything in the development database, runs all migrations, then adds reference data,
the test staff accounts below and demo members, accounts and loans. Run it again whenever you want a
clean slate.

### 5. Start the API

```bash
npm run dev
```

Wait for `Nest application successfully started`, then check:

- http://localhost:4000/api/v1/health returns `{"status":"ok", ...}`
- **API docs (Swagger):** http://localhost:4000/api/docs
- **Emails** (new-device sign-in alerts, temporary passwords, notifications, daily summaries): http://localhost:8025

`npm run dev` reloads on every code change. It also runs the background worker in the same process
(`WORKER_ENABLED=true`), which handles notifications, emails and the daily jobs.

### 6. Sign in

Every test account has the password **`Jsk@12345`**. The sign-in code (OTP) is always **`123456`**
locally (`OTP_PROVIDER=mock`). Sign in with the username or the staff ID.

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

There are also cashiers `manoj.t` and `vikram.s`, recovery agent `arvind.t`, and `ramesh.c`, who is
seeded as **disabled** to show that state. Seeded accounts can sign in at any time of day; accounts
created through the API must pick one of the three login-hours presets.

Approval codes (for actions like approving a loan, a top-up or closing the day) are also `123456`
locally. No code is emailed while `OTP_PROVIDER=mock`; set `OTP_PROVIDER=email` to receive real
random codes in Mailpit instead.

Staff created through `POST /api/v1/staff` get a temporary password (shown in the response and
emailed to Mailpit). After the OTP they must call `POST /api/v1/auth/password/change` before
anything else works.

**From a terminal:**
```bash
curl -s -H 'Content-Type: application/json' -d '{"login":"krishna.v","password":"Jsk@12345"}' \
  http://localhost:4000/api/v1/auth/staff/login            # → { "challengeId": "...", ... }
curl -s -c jar.txt -H 'Content-Type: application/json' \
  -d '{"challengeId":"<challengeId from above>","code":"123456"}' http://localhost:4000/api/v1/auth/staff/otp/verify
curl -s -b jar.txt http://localhost:4000/api/v1/dashboard/summary
```

### 7. Run the frontend against it (optional)

With the API running, start the frontend from its repository
([jatin-vashisht/JSKCRM](https://github.com/jatin-vashisht/JSKCRM), branch `backend-integration`):

```bash
npm install
echo API_URL=http://localhost:4000 > .env.local
npm run dev               # http://localhost:3000, sign in as krishna.v / Jsk@12345 / 123456
```

The frontend forwards `/api/v1/*` to `API_URL`, so the session cookie stays first-party and no CORS
setup is needed. `CORS_ORIGINS` in `.env` only matters if a browser calls the API directly.

### Stopping and starting again

```bash
npm run infra:down        # stop the containers; your data is kept
npm run infra:up          # start them again later, then: npm run dev
npm run infra:down -- -v  # stop AND delete all local data (Postgres, Redis, S3Mock files)
```

After `infra:down -- -v`, run `npm run infra:up` and `npm run db:reset` again.

## Everyday commands

| Command | What it does |
|---|---|
| `npm run dev` | API + worker with reload on change (port 4000) |
| `npm test` | all unit and end-to-end tests (needs `infra:up`) |
| `npm run test:coverage` | tests with a coverage report |
| `npm run typecheck` | TypeScript check without building |
| `npm run build` | compile to `dist/` |
| `npm start` | run the compiled API (`dist/main.js`) |
| `npm run worker` | run only the background worker (`dist/worker.js`; for production with `WORKER_ENABLED=false`) |
| `npm run db:reset` | wipe the dev database, migrate and seed |
| `npm run db:migrate` | apply new migrations only (keeps your data) |
| `npm run db:seed` | add the seed data again |
| `npm run storage:check` | check the app can write, read and delete in the configured bucket |

## Tests (test-driven: write the test first)

```bash
npm test             # unit specs (src/**/*.spec.ts) + end-to-end tests (test/**/*.test.ts)
npm run typecheck
npm run build
```

End-to-end tests start the real app against the Docker containers, using a **separate database**
(`jsk_crm_test`), Redis database 1 and a separate bucket. The test database is wiped at the start of
every run, so your development data is never touched. The whole suite takes a few minutes.

## Troubleshooting

| Problem | Fix |
|---|---|
| `port is already allocated` on `infra:up` | Something else uses that port (often a local Postgres or Redis). Stop it, or change the port in `.env`: for example `POSTGRES_PORT=5433`, and update the port in `DATABASE_URL` and `TEST_DATABASE_URL` to match. Same idea for `REDIS_PORT` / `REDIS_URL` / `TEST_REDIS_URL`, `MAILPIT_SMTP_PORT` / `SMTP_PORT`, `S3MOCK_PORT` / `S3_ENDPOINT`. |
| `Cannot connect to the Docker daemon` / `docker: command not found` | Start Docker Desktop and wait until it says it is running. |
| The app exits at start with `Invalid environment` | A value in `.env` is missing or wrong; the message names it. Compare with `.env.example`. |
| `database "jsk_crm_test" does not exist` when running tests | The Postgres volume was created before the test-database script ran. Run `npm run infra:down -- -v` and `npm run infra:up` (this deletes local data; run `npm run db:reset` afterwards). |
| Requests hang for ~30 s and fail (`Failed query` in the log), usually right after `infra:up` or a Docker restart | The API started while Docker was still binding the ports, and its database connections got stuck. Stop `npm run dev` (Ctrl+C) and start it again. (Tracked as SKIP-INFRA-5 in the tracker.) |
| A few end-to-end tests fail with `Test timed out in 30000ms` | The suite starts the real app many times, and a busy machine can push a test past 30 s. Rerun only those files, e.g. `npx vitest run test/limits.test.ts`. A test that fails again on its own is a real failure. |
| `relation "..." does not exist` | Run `npm run db:reset` (or `npm run db:migrate` to keep data). |
| S3Mock shows "unhealthy" on the first start | It is slower to start than the others. Run `npm run infra:up` again. |
| `npm install` fails with an engine error | Upgrade Node.js to 22.12 or newer. |
| Sign-in says the account is locked | Five wrong passwords lock it for 15 minutes. Wait, or run `npm run db:reset`. |

## Configuration: moving to other infrastructure means changing `.env` only

Every host, credential and provider is read from the environment and checked at start-up
(`src/config/env.ts`). The app refuses to start with unsafe production settings (mock OTP, insecure
cookies, the public development encryption key, local file storage).

| Concern | Local (now) | Production (EC2 / AWS / Brevo) |
|---|---|---|
| Database | `DATABASE_URL=postgres://jsk:…@localhost:5432/jsk_crm` | the Postgres container on EC2 |
| Redis | `REDIS_URL=redis://localhost:6379/0` | the Redis container on EC2 |
| OTP | `OTP_PROVIDER=mock` (always 123456) | `OTP_PROVIDER=email` (random code by email) |
| Email | `SMTP_HOST=localhost SMTP_PORT=1025` (Mailpit) | `SMTP_HOST=smtp-relay.brevo.com SMTP_PORT=587 SMTP_USER/SMTP_PASSWORD` |
| Files | `STORAGE_DRIVER=s3` against S3Mock (`S3_ENDPOINT=http://localhost:9090`) | the real S3 bucket, `S3_ENDPOINT` empty ([docs/AWS-SETUP.md](docs/AWS-SETUP.md)) |
| Encryption key | public development key | your own `FIELD_ENCRYPTION_KEY` (`openssl rand -base64 32`), backed up |
| Cookies | `COOKIE_SECURE=false` | `COOKIE_SECURE=true` (HTTPS) |
| CORS / links | `CORS_ORIGINS` and `APP_URL` = `http://localhost:3000` | `https://crm.<domain>` |

What the owner still has to provide (AWS, Brevo, domain, server): [docs/OWNER-ACTIONS.md](docs/OWNER-ACTIONS.md).

## Project documents

| File | What's in it |
|---|---|
| [docs/TRACKER.md](docs/TRACKER.md) | module status, every API endpoint, skipped items (SKIP-…), assumptions (A…), notes for the frontend (FE-…) |
| [docs/DECISIONS.md](docs/DECISIONS.md) | decisions taken while building modules 11–15, and why |
| [docs/AWS-SETUP.md](docs/AWS-SETUP.md) | what to create in AWS (S3 bucket, access) and where each value goes |
| [docs/OWNER-ACTIONS.md](docs/OWNER-ACTIONS.md) | what's needed from the owner and the society before going live |

The product requirements (PRD) and the original backend plan (decisions D1–D19) are kept outside
this repository; the documents above refer to them by section.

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
  scripts/         storage-check (npm run storage:check)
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
docker/            Postgres init script (creates the test database)
docker-compose.yml Postgres, Redis, Mailpit, S3Mock (local S3)
```

## API conventions
- Base path `/api/v1`; JSON only; session cookie `jsk_sid` (HttpOnly, SameSite=Lax).
- Money: integer **paise** in fields ending `Paise`. Rates: basis points (`1200` = 12%). Dates: `YYYY-MM-DD` (Asia/Kolkata).
- Errors: `{ "code": "STABLE_CODE", "message": "Plain English", "fieldErrors"?: {...}, "details"?: {...} }`.
- Every route needs a session unless marked `@Public()`; permissions via `@RequirePermissions('key')`.
