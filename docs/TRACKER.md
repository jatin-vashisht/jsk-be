# Build tracker: what's done, what's skipped, what we assumed

Living record for the backend build. **Update it at the end of every module.**
Sources of truth for scope: [`../../docs/PRD.md`](../../docs/PRD.md) (screens, flows, open questions §14) and
[`../../docs/backend-plan.md`](../../docs/backend-plan.md) (architecture, decisions §13).

Legend: ✅ done and tested · 🟡 partly done · ⏭️ skipped for now (see the Skipped list) · 🔜 next up · ⬜ not started

---

## 1. Module progress

Work goes module by module. A module is **done** only when everything in the "Definition of done" (§5) is true.

| # | Module | Status | Notes |
|---|---|---|---|
| 0 | Foundation: Docker infra, config, DB + migrations, errors, logging, Swagger, test harness | ✅ | Postgres 16, Redis 7, Mailpit via `docker compose` |
| 1 | Auth & sessions (staff) | ✅ | Password + OTP (mock 123456 / email), sessions, lockout, audit. Member portal login ⏭️ |
| 2 | Access control (roles, permissions, per-staff overrides) | ✅ | Matrix from PRD §2.2. Branch scoping ⏭️ |
| 3 | **Dashboard** (super admin + cashier) | ✅ | 6 endpoints. Work-limit card and to-do list ⏭️ |
| 4 | Staff (list, add, profile, disable, reset password) | ⬜ | |
| 5 | Settings (society, branches, schemes, fees, security, limit rules) | ⬜ | |
| 6 | Members & KYC (register, approve, profile, edit history, deactivate) | ⬜ | Member approval process is an open question |
| 7 | Deposit accounts (SB, CD, RD, FD, shares) | ⬜ | |
| 8 | Cash: PostingService + receipts + double-entry ledger | ⬜ | |
| 9 | Daily work limits & top-ups | ⬜ | |
| 10 | Loans (application → guarantors → approval → issue → EMIs → closure) | ⬜ | Several parts wait on answers (eligibility, tenures, approvers) |
| 11 | Day book / day end | ⬜ | Strict vs calendar business date is an open question |
| 12 | Notifications (in-app, email; SMS later) + BullMQ worker | ⬜ | |
| 13 | Files (S3 uploads, local S3 stand-in) | ⬜ | |
| 14 | Reports & exports | ⬜ | |
| 15 | Audit log screen, search, help desk | ⬜ | Audit *writing* exists since module 1 |

---

## 2. Done log

| Date | What | Tests |
|---|---|---|
| 2 Dec 2026 | Foundation, Auth, Access control, Dashboard. Demo seed with 12 test staff accounts. | 82 passing (35 unit, 47 end-to-end against real Postgres/Redis/Mailpit) |
| 2 Dec 2026 | Dashboard hardening before moving on: empty-database, India-midnight and month-start edge cases; per-person permission overrides; Swagger completeness; demo-data money invariants; error filter, health failure path, OTP email wording, label wording | **130 passing**, coverage 98.5% statements / 93% branches (`npm run test:coverage`) |

### Dashboard API (module 3)
All under `/api/v1/dashboard`, money in **paise**. Full shapes are in Swagger (`/api/docs`).

| Endpoint | Screen part (PRD §5.4) | Permission |
|---|---|---|
| `GET /summary` | 4 KPI cards with % change | `dashboard.society` |
| `GET /flows?range=6m\|1y` | Collections vs Disbursements chart + footer totals | `dashboard.society` |
| `GET /portfolio` | Loan Portfolio card + at-risk alert | `dashboard.society` |
| `GET /recent-transactions?type=all\|deposits\|emis\|disbursals&limit=6` | Recent Transactions table | `dashboard.society` |
| `GET /emis-due?limit=6` | EMIs Due Today card | `dashboard.society` |
| `GET /my-counter` | Cashier dashboard (Figma 53-2749) | `cash.post` |

---

## 3. Skipped for now (pick these up later)

| ID | What was skipped | Why | Unblocked by |
|---|---|---|---|
| SKIP-AUTH-1 | One login identifier format. Login accepts **both** username and staff ID (`STF-004`), any case | Decision D13 / PRD §14 Q1 is open | Answer to Q1 |
| SKIP-AUTH-2 | Allowed login hours, office-network-only login, society-wide inactivity minutes | Needs the Settings module; env defaults are used now (`SESSION_IDLE_MINUTES=30`) | Module 5 |
| SKIP-AUTH-3 | New-device sign-in alerts and the "Where you're signed in" device list | Needs `known_devices`, GeoIP file and the Settings/Security screen | Module 5 |
| SKIP-AUTH-4 | Change password, forced change at first login, admin password reset | Belongs to the Staff module | Module 4 |
| SKIP-AUTH-5 | Member portal login (member ID + mobile + SMS OTP) | Portal scope (PRD §14 Q10) and SMS provider (D7) are open | Answers to Q10 and D7 |
| SKIP-AUTH-6 | Step-up approval OTP bound to an action/record/amount | Built with the first approval flow (top-ups or loans) | Module 9 or 10 |
| SKIP-AUTH-7 | CSRF double-submit token and request rate limiting | SameSite=Lax cookie, JSON-only API, CORS allow-list and password lockout cover the basics now | Before go-live |
| SKIP-AUTH-8 | Session cache in Redis | Sessions are read from Postgres; fine at this size | Only if needed |
| SKIP-DASH-1 | Cashier "Today's work limit" card and "Request more limit" (`workLimit` is `null`) | Needs the Daily limits module | Module 9 |
| SKIP-DASH-2 | Cashier to-do list (KYC documents missing, passbook ready to print, overdue follow-up) | Needs member documents, passbook printing and recovery data | Modules 6, 7, 10 |
| SKIP-DASH-3 | Branch-level dashboards (does a branch manager see only their branch?) | D16 / PRD §14 Q12 open. Society-wide figures for now; the cashier view is already branch-scoped | Answer to Q12 |
| SKIP-DASH-4 | Business date from day-end close | "Today" is the calendar date in Asia/Kolkata until the Day book exists (D12 / Q18) | Module 11 + answer to Q18 |
| SKIP-DASH-5 | Collection-efficiency target (95%) as a society setting | Hard-coded constant for now | Module 5 |
| SKIP-INFRA-1 | S3 and a local S3 stand-in container | Not needed until uploads | Module 13 |
| SKIP-INFRA-2 | BullMQ worker process and queues | Not needed until the first scheduled job | Module 12 |
| SKIP-INFRA-3 | Production Dockerfile, production compose, Caddy, backups to S3 | Deployment phase | Before go-live |
| SKIP-INFRA-4 | ESLint/Prettier configuration | Type checking (`npm run typecheck`) runs in the build | Any time |
| SKIP-DATA-1 | Members, accounts, loans and transactions tables have only the columns the dashboard needs | Each module adds its own columns with its own migration | Modules 6–10 |

---

## 4. Assumptions made (⚖ confirm with the society)

| ID | Assumption | Where it matters |
|---|---|---|
| A1 | **Total members** = active + dormant. Pending approval, deactivated and rejected are not counted. "New this month" uses the registration date | Dashboard KPI |
| A2 | **Collection** = completed money *in* of type deposit, EMI, fee or share capital. Cheques count only after clearing. Today's % change compares with an average working day of last month | Dashboard KPI, chart |
| A3 | **Loan outstanding** = principal outstanding + unpaid interest on EMIs due up to today | Dashboard KPI, portfolio |
| A4 | **Overdue buckets**: 1–30 days late = "Overdue 1–30"; more than 30 days = "NPA · 30+"; "Due this week" = an EMI due today or within the next 7 days | Portfolio card |
| A5 | **Collection efficiency** = EMI amount paid ÷ EMI amount that fell due in the period | Chart footer |
| A6 | The society-wide dashboard is for Super Admin, Branch Manager and Accountant. The counter dashboard is for anyone allowed to post cash. Data Entry sees neither | Permissions |
| A7 | "EMIs due today" = due today + still unpaid from the last 7 days | EMIs card, cashier list |
| A8 | A guarantor is "not yet notified" if they guarantee an NPA loan and no notice was sent since its oldest unpaid due date | At-risk alert |
| A9 | Staff email is required; login and approval OTPs go to email (D7 proposed) | Auth, Staff |
| A10 | Each staff role's defaults come from PRD §2.2; `dashboard.society` and `cash.post` were added as capabilities | Access |

## Tech decisions taken while building
| Decision | Why |
|---|---|
| NestJS **11** (not 12) | NestJS 12 is ESM-only and `nestjs-zod` doesn't support it yet. 11 is still maintained (11.2.12, Nov 2026). Revisit later |
| TypeScript **5.9** (not 7) | TS 7 (native compiler) changes options NestJS relies on; the Nest 11 CLI ships with 5.9 |
| Vitest + SWC, tests against **real** Postgres/Redis (separate `jsk_crm_test` DB) | Money and date logic must be tested against the real database, not mocks |
| UUID v7 generated in the app | Time-ordered IDs; Postgres 16 has no built-in v7 |
| Audit log made append-only by a DB trigger | Even an app bug can't rewrite history |

---

## 5. Definition of done (check before moving to the next module)
1. Tests written **first** for the module's API, rules and edge cases (red → green), including: no data at all,
   permission denied for every role that shouldn't have access, validation errors, India-timezone date boundaries.
2. `npm test` all green, `npm run typecheck` clean, `npm run build` succeeds; `npm run test:coverage` shows
   no untested branches in the module's own files.
3. Real server run: endpoints called with a seeded account (curl or Swagger) and the responses checked.
4. Swagger documents every endpoint and response.
5. Skipped items and assumptions recorded above; seed data updated so the screen shows realistic numbers.
