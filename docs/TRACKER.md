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
| 4 | **Staff** (list, stats, export, add + drafts, profile, edit, disable/enable, reset password, login activity, day's transactions) + change password, temporary passwords, login hours | ✅ | 17 endpoints. Limit columns/tabs ⏭️ (Daily limits module), uploads ⏭️ (Files) |
| 5 | Settings (my profile, security, notifications; society, branches, schemes, fees, limit rules) | 🔜 | |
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

| 2 Dec 2026 | **Staff module** (+ change password, temporary passwords that expire, forced change at first sign-in, allowed login hours on every request, Aadhaar/PAN encrypted with AES-256-GCM). Checked live: create → welcome email in Mailpit → first sign-in blocked until the password is changed | **204 passing**, coverage 98.8% statements / 92.7% branches |

### Staff API (module 4)
All under `/api/v1/staff`, **super admin only** (`superadmin` permission).

| Endpoint | Screen part (PRD §5.29–5.31) |
|---|---|
| `GET /?tab=all\|active\|disabled&role=&branchId=&q=&page=&pageSize=10\|25\|50` | Staff list |
| `GET /stats` | KPI cards: total, active/disabled, drafts, seats used, signed in today (first time and who) |
| `GET /export.csv` | Export button |
| `GET /form-options` | Add staff form: next staff ID, seats, 6 roles with default permission grid and default limits, branches, "Reports to" list, login-hour presets |
| `POST /` | Create staff → temporary password (shown once + emailed) |
| `GET/POST/PUT/DELETE /drafts[/:id]` | Save draft / continue later (Aadhaar never stored in drafts) |
| `GET /:staffNo` | Profile: Overview + Permissions tabs (Aadhaar masked, PAN decrypted for the super admin) |
| `PATCH /:staffNo` | Edit (audited before/after, identity numbers masked in the audit) |
| `POST /:staffNo/disable` · `/enable` · `/reset-password` | Row menu / profile buttons |
| `GET /:staffNo/login-activity` | Login activity tab (browser · OS, active/ended/expired) |
| `GET /:staffNo/transactions?date=` | Today's transactions tab |

Also: `POST /api/v1/auth/password/change` (Settings → Security; replaces a temporary password).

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

### Frontend connection (jsk-fe, 2 Dec 2026, **uncommitted local changes, not pushed**)
`jsk-fe` forwards `/api/v1/*` to this backend (`next.config.ts` rewrites, `API_URL` in `jsk-fe/.env.local`), same origin as production behind Caddy. Checked in a visible browser: **22/22 flows pass**.

| Screen | Live from the API | Still demo data ("Preview" tag) |
|---|---|---|
| Login → OTP → (change password) → dashboard, logout, route guard | ✅ all | — |
| Society dashboard (super admin, branch manager, accountant) | ✅ KPIs, chart 6M/1Y, portfolio, recent transactions + tabs, EMIs due | — |
| Counter dashboard (cashier, loan officer, recovery agent) | ✅ collected / paid out / EMIs due / KYC waiting, branch EMI list, my entries | Work-limit card, To-do list |
| Start page (data entry) | ✅ | — |
| Staff list | ✅ list, search/filters/tabs (server-side), stats, seats, export CSV, reset password, disable/enable | Limit columns show "—" |
| Add staff | ✅ next ID, roles/defaults, branches, managers, create + temporary password dialog, save draft | Photo / ID uploads |
| Staff profile | ✅ overview, permissions, login activity, today's transactions, reset/disable/enable | Limit history, top up |

## 3. Skipped for now (pick these up later)

| ID | What was skipped | Why | Unblocked by |
|---|---|---|---|
| SKIP-AUTH-1 | One login identifier format. Login accepts **both** username and staff ID (`STF-004`), any case | Decision D13 / PRD §14 Q1 is open | Answer to Q1 |
| SKIP-AUTH-2 | Office-network-only login and the society-wide inactivity minutes. (**Login hours are done** in module 4.) The office-network flag is stored per staff member but not enforced: there is no screen to enter the office's IP addresses yet | Needs the Settings module; env default `SESSION_IDLE_MINUTES=30` is used now | Module 5 |
| SKIP-AUTH-3 | New-device sign-in alerts and the "Where you're signed in" device list | Needs `known_devices`, GeoIP file and the Settings/Security screen | Module 5 |
| ~~SKIP-AUTH-4~~ | ~~Change password, forced change at first login, admin password reset~~ | **Done in module 4** | — |
| SKIP-STAFF-1 | Staff list limit columns (today's limit, used, remaining, status "Limit exhausted / Not topped up / Can't post cash"), the On duty / Limit exhausted / Not topped up / Off today tabs, KPI "Today's limit allotted / used", profile "Limit history" tab and "Top-ups given today" / "This month" KPIs | All come from daily limits and top-ups | Module 9 |
| SKIP-STAFF-2 | Staff photo (webcam/upload) and Aadhaar/PAN copy uploads on Add staff | Needs S3 uploads | Module 13 |
| SKIP-STAFF-3 | "Approvals pending" KPI on the staff profile | Needs the approvals flows | Modules 9/10 |
| SKIP-STAFF-4 | "Off today / On leave" duty status | No attendance or leave data in the PRD | Ask the society if needed |
| SKIP-FE-1 | Edit staff screen (API `PATCH /staff/:staffNo` is ready; the frontend has no edit screen yet) | Not designed in Figma | Design + frontend |
| SKIP-FE-2 | Re-opening a saved Add-staff draft (`?draft=`) in the frontend (save works) | Frontend work | Frontend |
| SKIP-FE-3 | Settings → Security change-password dialog still uses the mock (the forced change after a temporary password is live) | Comes with module 5 | Module 5 |
| SKIP-FE-4 | "Keep me signed in on this device" has no effect (sessions last up to 12 h) | Not in the plan's session rules yet | Decide with the society |
| SKIP-FE-5 | `npm run lint` in jsk-fe crashes (`hermes-parser` files missing) and `tsc` reports a parse error inside `@types/node` 20.19 | Broken local `node_modules` (pre-existing); a clean `npm install` should fix it | Reinstall jsk-fe dependencies |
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
| A11 | **Staff seats** count active *and* disabled accounts (the mock shows "12 of 15" with one disabled); drafts don't use a seat | Add staff |
| A12 | All Staff screens are super-admin only (as in the frontend), although the PRD persona says branch managers "manage branch staff" | Staff permissions |
| A13 | Temporary passwords are **shown once to the super admin and emailed** (PRD says SMS; D7 moved staff messages to email). They expire after 72 h (`TEMP_PASSWORD_HOURS`) | Add staff, reset |
| A14 | Default daily limits come from PRD §2.3. ⚖ The Add staff mock suggests ₹75,000 for a recovery agent, the limit-rules screen says ₹50,000; we use ₹50,000 | Add staff |
| A15 | Staff Aadhaar is stored **encrypted** (full number) and shown as XXXX XXXX 1234 (D5); the form's text "Only the last 4 digits are stored" must change | Add staff |
| A16 | Changing a staff member's role without giving limits applies the new role's default limit; their custom permission ticks are reset to the new role's defaults | Edit staff |
| A17 | Username can't be changed after creation (it's the login); staff ID is assigned automatically as the next `STF-###` | Add staff |
| A18 | The login-hour presets all end by 8 PM, so staff can't work late. Seeded test accounts have **no** restriction so development works at any hour | Login |

## Frontend changes needed (record for the frontend team)
| ID | Screen | Change |
|---|---|---|
| FE-1 | Add staff, My profile | **Email required** (OTP channel); helper text "Sign-in codes are sent to this email" |
| FE-2 | Login | After OTP, if `mustChangePassword` is true, go straight to a change-password screen (`POST /auth/password/change`); every other call returns `403 PASSWORD_CHANGE_REQUIRED` until then |
| FE-3 | Add staff | Send codes, not labels: role `CASHIER`, gender `male`, employment `probation`, login hours `tue_sun_10_19`, dates `YYYY-MM-DD`, money in paise; use `GET /staff/form-options` for the lists, next staff ID and role defaults |
| FE-4 | Add staff | Aadhaar text → "Stored encrypted; only the last 4 digits are ever shown"; temporary password text → "Shown once here and emailed" |
| FE-5 | Add staff | "Photo / Aadhaar & PAN copies" can't be required until uploads exist (module 13) |
| FE-6 | Login | Show the API's messages for `OUTSIDE_LOGIN_HOURS`, `TEMP_PASSWORD_EXPIRED`, `ACCOUNT_LOCKED`, `ACCOUNT_DISABLED` |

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
