# Build tracker: what's done, what's skipped, what we assumed

Living record for the backend build. **Update it at the end of every module.**
Sources of truth for scope: the PRD (screens, flows, open questions §14) and the backend plan
(architecture, decisions §13). Both are kept outside this repository.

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
| 5 | **Settings** (my profile, security & signed-in devices, notification choices; society profile, rates, fees, member notifications, security policy, collection target; daily limit rules; branches) + new-device sign-in alerts | ✅ | 18 endpoints. Photo ⏭️ (Files), office networks ⏭️, rate history ⏭️ |
| 6 | **Members & KYC** (register, list + stats + export, profile, edit with history, KYC check, committee approval/rejection, activity, deactivation checks) | ✅ | 13 endpoints. Fee collection ⏭️ (Cash), passbook ⏭️ (Deposits), deactivation itself ⏭️, uploads ⏭️ |
| 7 | Deposit accounts **+ the money core** (accounts can't hold money without postings): double-entry ledger + PostingService (deposit, withdrawal, fee, share; idempotent; balanced journal per transaction), receipts, open SB/RD/FD, collect registration fees (opens CD + share accounts), counter deposits/withdrawals, Deposits screen, passbook | ✅ | Countersign, reversals, EMIs, interest jobs, daily limits stay in their modules. **Connected to the frontend 3 Dec** |
| 8 | **Cash**: transactions register (filters, KPIs, net, CSV), entry details with ledger lines, receipt reprint, countersign of large withdrawals (held → approve with code / decline), reversals (whole receipt, contra entries) + **step-up approval codes** bound to action, record, amount and person | ✅ | 12 endpoints. Notifications to approvers ⏭️ (module 12), EMI / loan / interest reversals ⏭️ |
| 9 | **Daily work limits & top-ups**: each counted cash entry uses the poster's limit inside the posting (row-locked), largest single entry, enforcement switch; top-ups (one or many staff, approval code bound to the batch, daily maximum, branch managers when the rules allow), extra-limit requests (approve with any amount / decline), Daily Top-up screen data, history, your own limit, the cashier dashboard card | ✅ | 6 endpoints. Morning preparation job, warnings to the super admin, carry-forward and other reset times ⏭️ (module 12) |
| 10 | **Loans**: new loan (draft / submit, borrower and guarantor checks, eligibility), block guarantor funds (liens), approve with a code / reject, issue (savings, NEFT or cash; fee and shares deducted; DSB voucher), register + KPIs + details, EMIs (penal → interest → principal, part payments), closure and foreclosure (liens released), EMI reversal, loan transactions + statement, Repayments, Guarantors register + notices, Recovery list | ✅ | 25 endpoints. Documents ⏭️ (module 13), messages and the overdue job ⏭️ (module 12), recovery map location ⏭️ (open) |
| 11 | **Day book / day end**: every voucher of a day (filters by branch, staff, head, cash only), cash position from the cash ledger, totals by head, CSV; the cashier's cash count (a difference needs a note), the super admin's approval with a code, which **locks the date** for every posting; reopen today's day with a reason and a code | ✅ | 5 endpoints. Business date = India calendar date + closed-day lock (**DEC-01**, `docs/DECISIONS.md`). Branch-level counts, denominations, cash short/excess vouchers ⏭️ |
| 12 | **Notifications + background worker**: transactional outbox written with each change, BullMQ worker (in the API in dev, `node dist/worker.js` in production), in-app bell + email per person's preferences with retries; events: large withdrawal, new member, loan waiting / decided, extra-limit request / answer / top-up, limit warning (warn % and 100%), day book counted / approved; daily jobs with catch-up: 11 AM overdue scan (+ automatic guarantor letters), branch cash summary, 7 PM summary; bell API + "View all" | ✅ | 4 endpoints + the worker. SMS / WhatsApp ⏭️ (DLT), Brevo daily budget warning ⏭️. Decisions **DEC-06 … DEC-10** |
| 13 | **Files (S3)**: uploads through the API checked by size and real type (first bytes), `FileStorage` with an **S3** driver (Amazon S3 in production; **S3Mock** in docker-compose locally) and a local-folder driver; documents for members (photo, signature, Aadhaar, PAN, closure request), loans (application, income proofs, guarantor consent, agreement), staff (photo, Aadhaar, PAN) and profile photos; pending uploads attached when Register member / New loan / Add staff is saved; KYC views audited; hourly clean-up; `npm run storage:check` | ✅ | 5 endpoints. **AWS steps and `.env` values: `docs/AWS-SETUP.md`**. Decision **DEC-11**. Generated PDFs ⏭️ |
| 14 | **Reports & exports**: the 16-report library with Open / Download and "Last run", CSV reports (day book, cash book, staff collections, receipts & payments, loan ledger, overdue & NPA ageing, disbursement register, guarantor exposure, FD maturity, interest & TDS, member statement, share capital, trial balance, P&L, balance sheet) from the ledger and registers, each run stored in S3 `exports/` and kept in the export history; every export and download audited (one interceptor for every screen CSV) | ✅ | 3 endpoints + the export audit. Decision **DEC-12**. Scheduled reports, PDFs, expense vouchers, year-end closing ⏭️ |
| 15 | **Audit Log screen, global search, help desk**: the audit log in words (who, action, record, module, OTP, device) with search, module / OTP / date filters, paging and CSV export; search over members, loans, transactions and accounts (quick results + results page with counts, branch and date filters, only the groups you may see); tickets (raise, my tickets / all for the super admin, replies, status, notifications both ways, Aadhaar numbers refused) | ✅ | 9 endpoints. Decisions **DEC-13 … DEC-15**. Help articles / videos / system status stay static content ⏭️ |

---

## 2. Done log

| Date | What | Tests |
|---|---|---|
| 2 Dec 2026 | Foundation, Auth, Access control, Dashboard. Demo seed with 12 test staff accounts. | 82 passing (35 unit, 47 end-to-end against real Postgres/Redis/Mailpit) |
| 2 Dec 2026 | Dashboard hardening before moving on: empty-database, India-midnight and month-start edge cases; per-person permission overrides; Swagger completeness; demo-data money invariants; error filter, health failure path, OTP email wording, label wording | **130 passing**, coverage 98.5% statements / 93% branches (`npm run test:coverage`) |

| 2 Dec 2026 | **Staff module** (+ change password, temporary passwords that expire, forced change at first sign-in, allowed login hours on every request, Aadhaar/PAN encrypted with AES-256-GCM). Checked live: create → welcome email in Mailpit → first sign-in blocked until the password is changed | **204 passing**, coverage 98.8% statements / 92.7% branches |

| 3 Dec 2026 | **Settings module**: society settings (one save = one transaction + one audit entry with only what changed), daily limit rules (checked against each other, feed Add staff), branches, "Your account" (/me), new-device sign-in emails, society inactivity timeout applied to every session at once, collection target on the dashboard, real client IP behind Caddy (`TRUST_PROXY_HOPS`). Checked live on the dev DB: 14/14 | **288 passing**, coverage 99.1% statements / 94.3% branches; every branch in the module's own files covered |

| 3 Dec 2026 | **Members & KYC module**: registration (Aadhaar/PAN/bank encrypted, duplicates blocked by keyed hash, age 18+ by India date, fees listed from Society settings), list with every filter + stats + CSV, profile with accounts/loans/guarantees summaries, edit with reason and per-field history (bank numbers masked), KYC check and committee decision, activity, deactivation checks. Demo members now have full (masked) profiles. Checked live on the dev DB: 16/16 | **332 passing**, coverage 99.3% statements / 95.3% branches; every branch in the module's own files covered |

| 3 Dec 2026 | **Deposits & money core (module 7)**: chart of accounts and double-entry ledger (every entry must balance — deferred DB trigger; journal is append-only), PostingService (locks the accounts, rules, TXN/RCPT/PAY numbering per financial year, balanced journal, balance caches, audit; idempotency keys), counter deposits/withdrawals, opening SB/RD/FD, registration fees on one receipt (opens CD + share accounts), Deposits screen and passbook from the ledger. Demo data now has a journal entry for every transaction (balances = ledger, debits = credits). Checked live on the dev DB (its older demo transactions backfilled into the ledger): 11/11 | **388 passing**; every branch in the module's own files covered |

| 3 Dec 2026 | **Module 7 connected to the frontend** (Deposits screen, Open account, Record payment, passbook, registration fees on the success screen and the profile). Backend additions it needed: the overview lists branches for the Branch filter; `GET /deposits/accounts.csv` (every matching account, not one page); accounts recorded before deposit schemes existed now count under their product's main scheme (they were missing from the schemes table and tab counts on the dev DB). Browser check: 30/30 new flows + 22/22 and 8/8 earlier flows | **391 passing**; the deposits files stay 100% covered (statements and branches) |

| 3 Dec 2026 | **Cash (module 8)**: step-up approval codes (`/approvals/challenges`: the approver's own email, bound to the action, the record, the amount and the person; single-use, 5 tries, 3 resends), large withdrawals held for a countersign (amount held, no money moves, and every "available" figure — Deposits list, account details, member profile `heldPaise` — takes it off; a manager — never the person who entered it — countersigns with a code → PAY voucher dated that day; or declines with a reason), reversals by the super admin with a reason and a code (every entry on the receipt, mirror journal lines, original marked reversed, fees due again), transactions register + KPIs + CSV, entry details, receipt reprint (logged). Demo receipt numbers now carry the year (they repeated across years); the dev DB was renumbered (2,986). Checked live on the dev DB: 13/13 | **417 passing**; every branch in the new and changed cash / approvals files covered (the remaining uncovered lines in `guards.ts` and `otp.service.ts` predate this module) |

| 3 Dec 2026 | **Loans (module 10)**: application with live borrower and guarantor checks (3.5× deposits, one running loan, KYC, at most 3 guarantees, 20% of the loan blocked per guarantor from free deposits), LN-2026-0001 numbers, drafts; liens as rows + `blocked_paise`; approval code (`loan.approve`) / reject with a reason (liens released); issue to savings / NEFT / cash (processing fee and 5 shares deducted, cash within the payout cap and the daily limit; DSB voucher series; the schedule fixed from the 5th / 10th / 15th of next month); register with tabs, KPIs and portfolio health; details with projected schedule, guarantors and activity; EMIs (penal 2% a month by the day, then interest, then principal, oldest first; part payments; never more than everything owed), closure and foreclosure (payoff quote: principal + due interest + interest to date + penal) releasing every lien; EMI reversal by the super admin puts the instalments and outstanding back; Repayments (due / overdue / received + CSV), Guarantors register (tabs, KPIs, Notify all), Recovery list | **468 passing** (one dashboard test timed out once under low memory and passes alone); branches in the loans files covered except defensive guards |

| 3 Dec 2026 | **Daily work limits (module 9)**: limits per staff member per day (a new day = no limit until topped up), counted cash checked and used inside each posting (cash deposits, withdrawals, fees, EMIs, cash loan payouts, and transfers when switched on; UPI / cheque / NEFT never), the staff member's own excused kinds, largest single entry, a reversal gives that day's limit back, the super admin has no limit; top-ups with the batch-bound approval code, the ₹3,00,000 daily maximum and branch-manager rules; requests; Daily Top-up screen data; history; `/limits/me`; dashboard `workLimit` | **438 passing**; every branch in the limits files covered |

### Deposits & money API (module 7)
| Endpoint | Screen part (PRD) | Permission |
|---|---|---|
| `POST /transactions` | Record payment (§5.25): deposit to SB/CD/RD or withdrawal from SB; cash, UPI, cheque, NEFT, or transfer from the member's own savings → receipt | `deposits.create` / `withdrawals.create`, + `cash.post` for cash |
| `POST /accounts` | Open savings (optional opening deposit), RD (first instalment), FD (principal, term, maturity instruction) | `deposits.create` (+ `cash.post`) |
| `GET /accounts/:accountNo` | Account details, RD/FD terms | `deposits.view` |
| `GET /accounts/:accountNo/passbook?period=fy\|3m\|30d\|all&type=all\|credit\|debit` · `/passbook.csv` | Member passbook (§5.8): running balance, opening/closing, totals, CSV | `deposits.view` |
| `GET /deposits/overview` · `GET /deposits/accounts?tab=&status=&branchId=&q=` · `GET /deposits/accounts.csv` (same filters, every row) | Deposits screen (§5.23): KPIs, schemes, member capital, branch filter options, accounts list, Export | `deposits.view` |
| `POST /members/:memberNo/fees` | Registration fees (§5.6 result screen): one receipt, opens CD + share accounts | `members.create` (+ `cash.post`) |

### Cash API (module 8)
| Endpoint | Screen part (PRD) | Permission |
|---|---|---|
| `GET /transactions?q=&period=today\|7d\|30d\|all&type=&mode=&status=completed\|pending\|failed\|reversed&page=&pageSize=` | Transactions register (§5.24): newest first, who posted it, net of the filtered set (completed only) | any of `deposits.view`, `withdrawals.view`, `repayments.view` |
| `GET /transactions/stats` · `GET /transactions/export.csv` | KPI cards (last 30 days: collections, payouts, net inflow, needs attention) · Export | same |
| `GET /transactions/:txnNo` | Row detail: ledger lines, other lines on the receipt, countersign and reversal links | same |
| `GET /receipts/:receiptNo` | Reprint a receipt / voucher / reversal (every line, "duplicate", logged) | same |
| `POST /transactions` (changed) | A withdrawal above the society threshold returns **202** `pending_countersign` (no receipt yet, amount held) instead of an error. Accounts now carry `heldPaise`; `availablePaise` = balance − blocked − held | as before |
| `POST /approvals/challenges {action, recordId}` · `POST /approvals/challenges/:id/resend` | OTP dialog (§4.3): code to the approver's own email naming the action and amount | the action's permission |
| `POST /transactions/:txnNo/countersign {challengeId, otp}` · `POST /transactions/:txnNo/decline {reason}` | Countersign screen (§13 gap): pay out or decline a held withdrawal | `withdrawals.approve` (branch manager, super admin); not your own entry |
| `POST /transactions/:txnNo/reverse {reason, challengeId, otp}` | Reverse an entry (§5.20): contra entries for the whole receipt, REV number | `superadmin` |

### Daily limits API (module 9)
| Endpoint | Screen part (PRD) | Permission |
|---|---|---|
| `GET /limits/today` | Daily Top-up (§5.32): KPIs, every cash staff member (yesterday's and today's limit, used, left, status), pending requests, today's log | `limits.topup` (super admin); branch managers for their branch when "Who can top up" allows |
| `POST /limits/topups {items: [{staffNo, amountPaise}], reason, source?, requestId?, challengeId, otp}` | Bulk table, single top-up dialog, approving a request. Code: `POST /approvals/challenges {action: 'limits.topup', recordId: 'STF-004=5000000;STF-009=2500000'}` | same |
| `POST /limits/requests {amountPaise, message}` · `POST /limits/requests/:id/decline {note?}` | "Request more limit" (§5.18, §5.25) · Decline | the staff member · whoever tops up |
| `GET /limits/me` | Your limit today (Record payment, cashier dashboard, request dialog) | anyone |
| `GET /limits/staff/:staffNo/history?days=7` | Staff profile → Limit history | yourself, or whoever tops up |
| `GET /dashboard/my-counter` (changed) | `workLimit` is filled in (SKIP-DASH-1 done) | as before |

Posting now answers `409 LIMIT_NOT_TOPPED_UP`, `LIMIT_EXCEEDED` (details: limit, used, left) or `LIMIT_SINGLE_ENTRY` for counted cash over the limit.

Rules the PostingService enforces: account and membership open; money leaving an account ≤ balance − blocked; cash withdrawals ≤ the cash payout cap (₹20,000, a limit rule); withdrawals above the countersign threshold (₹50,000) are refused until countersign exists; non-cash needs a reference; one posting per idempotency key; two withdrawals at once can't overdraw (row locks).

| 23 Dec 2026 | **Day book / day end (module 11)**: decision D12 taken (DEC-01: calendar date, approved day locked). Day book read model over transactions + the cash ledger (opening = cash ledger before the day; reversals under the head they undo; reversed entries flagged on their own day), count → approve (code bound to the counted amount; refused with `DAY_CHANGED` when entries arrived after the count) → reopen (today only, reason + code). `DayLock` checked first in every posting path (counter, fees, EMIs, loan payouts, countersign, reversal). Checked live on the dev DB: count → approve → posting refused → reopen → posting works | **482 passing** (9 new end-to-end, 5 new unit); day book files 99% of lines (the one uncovered line is a helper for module 12) |

| 23 Dec 2026 | **Notifications + worker (module 12)**: `outbox_events` in the same transaction as each change (DEC-06), dispatcher with SKIP LOCKED and a savepoint per event, recipients by permission (role defaults ± personal overrides) minus whoever caused it, preferences per event (defaults from Settings), in-app rows + queued email rows (5 attempts with backoff, then failed; a sweep re-queues lost jobs), daily jobs once a day after their time (DEC-08), overdue scan with `loan_overdue_alerts` and automatic letter notices (DEC-10), BullMQ 5 worker (DEC-07). Checked live on the dev DB: the worker in the API process delivered the bell items and the emails (Mailpit), and the first tick ran the overdue scan (7 loans, 8 guarantor letters) and the 7 PM summary (11 emails) | **499 passing** (13 new end-to-end incl. the real BullMQ worker against Redis + Mailpit, 5 new unit); notifications files 99% of lines |

| 23 Dec 2026 | **Files (module 13)**: `files` table (pending / active / replaced / deleted), purposes and limits from PRD §8, magic-byte checks, keys without names or ID numbers, link-on-save in the same transaction as the member / loan / staff record (uploader only, right purpose, once), KYC view audit, soft delete with history, hourly clean-up of unsaved uploads, S3 driver (SSE-S3 on every put) verified against S3Mock, env checks (S3 needs a bucket; keys in pairs or none = instance role; local storage refused in production). `npm run storage:check` OK against S3Mock. Frontend: live upload tiles on Register member, New loan and Add staff, Documents card on the member profile and the loan Documents tab, profile photo | **513 passing** (9 new end-to-end incl. the S3 driver against S3Mock, 4 new unit, 1 new env rule) |

| 23 Dec 2026 | **Reports & exports (module 14)**: catalogue (PRD §5.26) with params per report and Last run; 15 CSV builders (trial balance / P&L / balance sheet from journal lines, balanced; ageing 1–30 / 31–90 / 90+; FD maturity 30 / 60 / 90; defaults: today, the financial year from 1 April); `report_runs` + the CSV stored through FileStorage (S3 `exports/`); `report.exported`, `report.downloaded` and `export.downloaded` (every screen CSV, with its filters) in the audit log. On the dev DB the trial balance balances | **525 passing** (7 new end-to-end, 5 new unit) |

| 23 Dec 2026 | **Audit Log, search, help desk (module 15)**: `audit-text.ts` (60+ actions in the screen's words, fallback for unknown codes), `/audit` with filters + CSV (the export audited by the interceptor), `/search` + `/search/suggest` (ILIKE over 4 groups, permission-scoped counts), `tickets` + `ticket_comments` (TKT-1001…, `ticket.raised` / `ticket.updated` notifications, reopen on the raiser's reply, Aadhaar-like numbers refused). Frontend: Audit Log, top-bar quick search and /search from the API, Help → My tickets / ticket dialog / New ticket | **535 passing** (6 new end-to-end, 4 new unit) |

| 25 Dec 2026 | **Published.** Backend pushed to the public repository [jatin-vashisht/jsk-be](https://github.com/jatin-vashisht/jsk-be) with a step-by-step README, checked from a clean clone on fresh Docker volumes (install → `infra:up` → `db:reset` → `dev` → sign-in → dashboard → emails in Mailpit → `storage:check` → `npm test`). Frontend committed on branch `backend-integration` of the private fork [jatin-vashisht/JSKCRM](https://github.com/jatin-vashisht/JSKCRM) (upstream Orgits/JSKCRM had no new commits since 2 Dec, so nothing to merge). Before that commit, `npm run lint` in jsk-fe (it had not run: a damaged `node_modules`, now reinstalled with `npm ci`) found 10 errors and 23 warnings, all in our changes: fixed (FE-41). Decision record: DEC-16 | Clean clone, full suite: 523/535 in 23 min. The 12 failures were 30 s timeouts in 7 files, and those files passed on rerun (128/129, then 129/129). jsk-fe lint, type-check and build clean; browser regression 49/49 in 6 suites |

### Audit, search and help desk API (module 15)
| Endpoint | Screen part (PRD) | Permission |
|---|---|---|
| `GET /audit?q=&module=&from=&to=&otp=&page=&pageSize=` · `GET /audit/export.csv` | Audit Log (§5.28): When, Who (role), Action in words, Record, Module, OTP, Device; Export | `audit.view` (super admin) |
| `GET /search/suggest?q=` · `GET /search?q=&type=&branch=&date=&limit=` | Top-bar quick results (§4.1) and Search results (§5.35): groups with counts (null = not yours to see) | signed in; each group by its view permission |
| `GET /tickets?status=&mine=` · `POST /tickets` · `GET /tickets/:no` · `POST /tickets/:no/comments` · `PATCH /tickets/:no {status, comment?}` | Help & support (§5.34): My tickets, New ticket, the thread; status by the super admin | signed in (own tickets); all tickets and status: super admin |

### Reports API (module 14)
| Endpoint | Screen part (PRD) | Permission |
|---|---|---|
| `GET /reports` | Report library (§5.26): categories, 16 reports, where each opens, what its download asks for, Last run | `reports.view` |
| `POST /reports/:code/runs {date?, from?, to?, memberNo?, loanNo?, days?}` | Download: generates the CSV, stores it (S3 `exports/`), returns the file to download; audited | `reports.view` |
| `GET /reports/runs?code=&page=&pageSize=` | Export history | `reports.view` |
| Every `GET …export.csv` (changed) | Each download writes `export.downloaded` (who, file, filters) to the audit log | — |

### Files API (module 13)
| Endpoint | Screen part (PRD) | Permission |
|---|---|---|
| `POST /files` (multipart: `file`, `purpose`, `owner?`) | Upload tiles (§8): with an owner (JSV-M-…, LN-…, STF-…, me) it becomes that record's current file; without one it waits for its form | member documents: `members.create` / `members.edit` · loan documents: `loans.create` / `loans.edit` · staff documents: `superadmin` · profile photo: yourself |
| `GET /files?owner=` | Documents card / tab: every kind of document with its current files, `canUpload` | `members.view` · `loans.view` · staff: `superadmin` or yourself |
| `GET /files/:id` · `GET /files/:id/content?download=1` | View / save a document (Aadhaar / PAN views audited) | as above; pending files: the uploader only; profile photos: everyone signed in |
| `DELETE /files/:id` | Remove (kept in the history) | as for uploading |
| `POST /members`, `POST /loans` / `PATCH /loans/:no`, `POST /staff` (changed) | `documents` = ids of files uploaded on the form, attached in the same transaction | — |
| `GET /members/:no` · `GET /me/profile` (changed) | `photoUrl` (member photo / your profile photo) | — |

### Notifications API (module 12)
| Endpoint | Screen part (PRD) | Permission |
|---|---|---|
| `GET /notifications?tab=all\|unread\|approvals\|loans&page=&pageSize=` | Bell (§5.36) and the "View all" page: items with module, time, Today / Yesterday group, read state, inline Approve / Decline for a waiting extra-limit request; chip counts | signed in (own items only) |
| `GET /notifications/unread-count` | Bell badge | signed in |
| `POST /notifications/:id/read` · `POST /notifications/read-all` | Opening an item · Mark all as read | signed in (own items only) |
| Worker (`npm run worker`, or `WORKER_ENABLED=true` in the API) | Delivers events every 3 s; emails with retries; daily jobs every minute (11:00 overdue scan, cash summary at the Society setting, 19:00 summary) | — |

### Day book API (module 11)
| Endpoint | Screen part (PRD) | Permission |
|---|---|---|
| `GET /day-book?date=&branch=&staff=&head=&cashOnly=` | Day book (§5.27): title and closed-by, cash cards (opening, receipts, payments, closing with counted / difference), entries, totals by head, sign-off (counted, approved, reopened), the date list (today + 30 days with status), filter options, what you can do (`can`) | `reports.view` |
| `GET /day-book/export.csv` (same filters) | Excel button | `reports.view` |
| `POST /day-book/:date/count {countedCashPaise, note?}` | Cash count (gap G10): again until approved; a difference needs a note (5+ characters); not for a future date | `reports.view` + `cash.post` |
| `POST /day-book/:date/approve {challengeId, otp, note?}` | Approve (code: `POST /approvals/challenges {action: 'daybook.approve', recordId: '2026-11-12'}`, bound to the counted amount) → day closed | `superadmin` |
| `POST /day-book/:date/reopen {challengeId, otp, reason}` | Reopen today's closed day (`daybook.reopen` code); the count is cleared | `superadmin` |
| Every posting (changed) | `409 DAY_CLOSED` once the date's day book is approved | — |

### Loans API (module 10)
| Endpoint | Screen part (PRD) | Permission |
|---|---|---|
| `GET /loans?tab=&scheme=&issued=any\|year\|30d&q=&page=&pageSize=` · `GET /loans/stats` · `GET /loans/export.csv` (same filters, every row) | Loan register (§5.12): status label ("Overdue 15 days", "NPA · 36 days", "Closed 5 Dec 2026"), KPIs, portfolio health with amounts, tab counts (`pending` = block pending + pending approval), Export | `loans.view` |
| `GET /loans/form-options` · `GET /loans/eligibility/:memberNo` · `GET /loans/guarantor-check/:memberNo?borrower=&amountPaise=&loanNo=` | New loan (§5.13): schemes, EMI days, fee and share rules; borrower card; guarantor card | `loans.view` |
| `POST /loans {memberNo, schemeCode, purpose, amountPaise, tenureMonths, emiDay, guarantors[], submit}` · `PATCH /loans/:loanNo` | Save draft (only the borrower needed) / submit (everything checked → `block_pending`) | `loans.create` |
| `GET /loans/:loanNo/block-options` · `POST /loans/:loanNo/blocks {blocks: [{memberNo, accountNo, amountPaise}]}` | Block funds (§5.14): each guarantor's 20% from the accounts chosen → `pending_approval` | `loans.view` · `loans.create` |
| `POST /loans/:loanNo/approve {challengeId, otp}` · `POST /loans/:loanNo/reject {reason}` | Approve (code: `POST /approvals/challenges {action: 'loan.approve', recordId: loanNo}`) → `ready_to_issue` · reject (liens released) | `loans.approve` (branch manager, super admin) |
| `POST /loans/:loanNo/issue {payout: savings\|neft\|cash, reference?}` | Issue loan (§5.16): DSB voucher, fee + shares deducted, schedule fixed → `active` | `loans.view` + `cash.post` |
| `GET /loans/:loanNo` | Loan info (§5.15): terms, stage, guarantors and blocks, schedule (projected before issue), activity | `loans.view` |
| `GET /loans/:loanNo/due` · `POST /loans/:loanNo/emis {amountPaise, mode, reference?, sourceAccountNo?, idempotencyKey?}` | Collect EMI (§5.18): what is due, then the receipt with the split and the instalments it paid | `loans.view` · `repayments.create` + `cash.post` |
| `GET /loans/:loanNo/foreclosure` · `POST /loans/:loanNo/foreclose {mode, reference?, sourceAccountNo?}` | Foreclosure (§5.19): today's payoff, then close (status `foreclosed`) | `loans.view` · `repayments.create` + `cash.post` |
| `GET /loans/:loanNo/transactions` · `GET /loans/:loanNo/statement.csv` | Loan transactions (§5.17): issue and each EMI with its split and balance after; statement | `loans.view` |
| `GET /repayments?tab=due\|overdue\|received&q=` · `GET /repayments/export.csv` | Repayments (§5.21): this month's dues, everything overdue, this month's receipts; tab counts | `repayments.view` |
| `GET /guarantors?tab=all\|overdue\|not_notified\|block_pending&scheme=&q=` · `GET /guarantors/stats` · `POST /guarantors/notify` | Guarantors (§5.11): register, KPIs, Notify all | `loans.view` · notify: `loans.edit` |
| `GET /recovery` | Recovery list (§5.22): running loans with an overdue EMI, oldest first, borrower and guarantor contacts | `repayments.view` |
| `POST /transactions/:txnNo/reverse` (changed) | EMIs can now be reversed (the instalments and outstanding go back); disbursals can't yet | `superadmin` |
| `GET /loans/:loanNo/part-payment?amountPaise=` · `POST /loans/:loanNo/part-payments {amountPaise, choice: reduce_emi\|reduce_tenure, mode, reference?, sourceAccountNo?}` | Part-payment (upstream Dec 2026): both choices with the new EMI / end date and interest saved; the receipt goes straight to principal and the unpaid EMIs are worked out again; the whole outstanding closes the loan | `loans.view` · `repayments.create` + `cash.post` |
| `GET /loans/:loanNo/top-up?amountPaise=&months=&emiDay=` · `POST /loans/:loanNo/top-ups {amountPaise, months, emiDay, purpose}` · `POST /loans/:loanNo/top-ups/:ref/cancel` · `POST /loans/:loanNo/top-ups/:ref/approve {challengeId, otp}` | Top-up (upstream Dec 2026): limit, quote, guarantors' extra 20% blocks; request (replaces a pending one) → super admin approves with a code (`POST /approvals/challenges {action: 'loan.top_up', recordId: TOP-…}`) → liens, payout less the 1% fee to savings (DSB voucher), new schedule | `loans.view` · `loans.create` · approve: `superadmin` |
| `GET /reports/loan-ledger?scheme=` | Loan ledger page: per loan principal repaid, part-payments, interest and late fees received, top-ups, outstanding | `reports.view` |
| `GET /dashboard/reports-glance` | Dashboard "Reports at a glance": closing cash and entries today, overdue & NPA, interest since 1 April, FDs maturing in 30 days | `dashboard.society` |

### Members API (module 6)
All under `/api/v1/members`. View: `members.view` (every role) · register: `members.create` (cashier, data entry, branch manager, super admin) · edit: `members.edit` (data entry, branch manager, super admin) · KYC check and committee decision: `members.approve` (branch manager, super admin).

| Endpoint | Screen part (PRD) |
|---|---|
| `GET /?q=&status=&kyc=&membership=&joined=30d\|12m\|over_1y&loans=active\|overdue&page=&pageSize=` | Members list (§5.5): loans column (active, outstanding, closed, overdue EMIs and ₹), deposits, "New" tag |
| `GET /stats` · `GET /export.csv` | Stat cards · Export |
| `GET /form-options` · `POST /` | Register new member (§5.6): next member ID, states, relations, membership types, fees → member **pending approval, KYC pending** + the fee lines (`feesCollected: false`) |
| `GET /:memberNo` | Member profile (§5.7): details, masked Aadhaar/PAN/bank, nominee, accounts, loans, guarantees, KPI summary |
| `PATCH /:memberNo` · `GET /:memberNo/changes` | Edit member (§5.9) with a reason; history of each changed field |
| `GET /:memberNo/activity` | Recent activity (registration, KYC check, approval, edits) |
| `POST /:memberNo/kyc/verify` · `POST /:memberNo/approve` · `POST /:memberNo/reject` | Gap G2: originals checked; committee approval (meeting date + resolution no.) → active; rejection with reason |
| `GET /:memberNo/deactivation-checks` | Deactivate step 1 (§5.10): loans, guarantees, liens, dues + premature FD warning |

### Settings API (module 5)
Society screens need `settings.society` (super admin by default); `/me/*` is every signed-in person, for themselves only.

| Endpoint | Screen part (PRD §5.33) |
|---|---|
| `GET /settings/society` · `PATCH /settings/society` | Society settings: profile (registered name read-only), loan + deposit rates, fees, member notifications, security (inactivity, withdrawal approval, OTP always on), collection target. PATCH takes any sections; schemes only the ones that change |
| `GET /settings/limit-rules` · `PATCH /settings/limit-rules` | Daily limit rules + "Default limits by role" (with active staff per role). Any subset; also the Security page's "Confirm top-ups with OTP" (`requireOtp`) |
| `GET /settings/branches` · `POST /settings/branches` · `PATCH /settings/branches/:id` | Branches (no screen yet, gap G14): add, rename, kind, address, close/reopen (not while staff are based there) |
| `GET /me/profile` · `PATCH /me/profile` | My profile (role and branch read-only; start pages limited to what you can open) |
| `GET /me/security` · `PATCH /me/security` | Security & login: password age, two-step login (email, always on), sign-in alerts on/off, top-up OTP |
| `GET /me/sessions` · `DELETE /me/sessions/:id` · `POST /me/sessions/sign-out-others` | Where you're signed in |
| `GET /me/notification-preferences` · `PATCH /me/notification-preferences` | Notification preferences (event × in-app/SMS/email; SMS not offered to staff) |

Also: sign-in now sets a long-lived `jsk_did` device cookie; a sign-in from a browser the person hasn't used before emails them ("New sign-in to your JSK account") unless they switched alerts off.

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

### Frontend connection (jsk-fe, 2–25 Dec 2026, branch `backend-integration` on the private fork jatin-vashisht/JSKCRM)
`jsk-fe` forwards `/api/v1/*` to this backend (`next.config.ts` rewrites, `API_URL` in `jsk-fe/.env.local`), same origin as production behind Caddy. Checked in a visible browser: **22/22 flows** (2 Dec: login, dashboards, staff) + **22/22 flows** (3 Dec: members and settings) + **30/30 flows** (3 Dec: deposits, fees, record payment, passbook) + **19/19 flows** (3 Dec: transactions as cashier, branch manager and super admin — held withdrawal, countersign with a code, decline, own entry, reversal, reprints) + **18/18 flows** (3 Dec: daily limits — refused before the top-up, request, approve / decline, bulk top-up with a code, over the limit, dashboard card, Staff list and profile) + **7/7 flows** (23 Dec: Audit Log, search, help desk — the log in words with the module filter and search, Export, top-bar quick search → results page, data entry sees no loans / transactions groups, a ticket with an Aadhaar number refused then raised, the super admin replies and resolves it from `?ticket=`, the cashier's bell shows the answer) + **7/7 flows** (23 Dec: reports — library with Last run, Share capital straight download + export history, Trial balance date dialog and a balanced file, Member statement asks for the member, Open → Day book, exports audited, data entry refused) + **6/6 flows** (23 Dec: files — a fake PDF refused by its bytes, four documents uploaded on Register member and attached on save, photo + Documents card on the profile, Aadhaar copy served as PDF and audited, loan agreement upload / remove, profile photo add / remove, Add staff ID copies) + **6/6 flows** (23 Dec: notifications — large withdrawal on the branch manager's bell within seconds, Approvals chip → Transactions, extra-limit request with Decline (answer on the cashier's bell) and Approve (→ Daily Top-up), day book ready, Mark all as read, View all page) + **10/10 flows** (23 Dec: day book — cashier counts (a mismatch needs a note), super admin approves with a code, posting refused on the closed day, reopen with a reason, cash-only / head / date filters, Show all, Excel, Cash book link, recovery agent refused) + **29/29 flows** (3 Dec: loans — loan officer applies (draft, then submit) and blocks guarantor funds, branch manager approves with a code, cashier issues to savings and collects a cash EMI, super admin reverses it, Notify all guarantors, Repayments, foreclosure from savings, recovery agent and data entry views) + an 8-flow re-check of the 2 Dec screens, no console errors other than the error responses the checks provoke on purpose.

| Screen | Live from the API | Still demo data ("Preview" tag) |
|---|---|---|
| Login → OTP → (change password) → dashboard, logout, route guard | ✅ all | — |
| Society dashboard (super admin, branch manager, accountant) | ✅ KPIs, chart 6M/1Y, portfolio, recent transactions + tabs, EMIs due | — |
| Counter dashboard (cashier, loan officer, recovery agent) | ✅ collected / paid out / EMIs due / KYC waiting, branch EMI list, my entries, **today's work limit** (left, used by kind, status, waiting request, Request more limit) | To-do list |
| Start page (data entry) | ✅ | — |
| Staff list | ✅ list, search/filters/tabs (server-side), stats, seats, export CSV, reset password, disable/enable, **today's limit per person + the allotted / used cards, ⚡ top-up** | On duty / Limit exhausted / Not topped up tabs |
| Add staff | ✅ next ID, roles/defaults, branches, managers, create + temporary password dialog, save draft | Photo / ID uploads |
| Staff profile | ✅ overview, permissions, login activity, today's transactions, reset/disable/enable, **today's limit card, Limit history tab, Top up limit** | — |
| Members list | ✅ list, search, every filter (server-side), stat cards (the "Pending KYC / approval" card = `status=needs_action`), paging, export CSV, export selected | Import, Send SMS, row ⋯ menu ("not available yet") |
| Register member | ✅ form → `POST /members` with field errors from the API (e.g. duplicate Aadhaar), success screen: **collect the fees there** (cash / UPI / cheque / NEFT → one receipt, CD + share accounts opened) | Document uploads (optional for now) |
| Member profile | ✅ header + KPIs, accounts (+ **Open account**), loans, guarantees, personal, KYC & bank (masked), nominee, recent activity, **Waiting for staff action** (KYC check, committee approval/rejection), **Registration fees not collected** card → collect | — |
| Member passbook | ✅ every account (savings, thrift, RD, FD, shares), periods, credits/debits, opening/closing, running balance, CSV export, `?account=` | — |
| Deposits | ✅ KPIs, schemes, member capital, accounts list (tabs, search, branch, status, server-side paging), export CSV, **Open account** (SB / RD / FD; paid by cash, UPI, cheque, NEFT or from savings) | Blocked accounts show "Part blocked" without the loan number (liens come with Loans) |
| Record payment | ✅ member search, deposits (SB / thrift / RD; from savings for thrift / RD) and withdrawals (SB, available balance after holds), API rules shown on the form (cash cap, insufficient funds, **daily limit**: "your limit: ₹x left", the over-limit box with Request more limit), receipt / voucher with RCPT / PAY numbers, large withdrawals → "Sent for countersign" (link to the entry), `?member=&account=&type=` | EMI repayment (Loans module) |
| Daily Top-up | ✅ KPIs, request cards (Approve → top-up dialog pre-filled, Decline), today's log, bulk table (yesterday, today, used, remaining, add amount, quick adds, Copy yesterday's limits), confirm with the approval code; `?approve=<request id>` | — |
| Transactions | ✅ KPI cards (30 days; "Needs attention" filters to pending), register with search / period / type / mode / status (server-side), net, paging, export CSV; entry panel (`?txn=`): ledger lines, other lines on the receipt, countersign (approval-code dialog) / decline for `withdrawals.approve` (not own entries), reverse for the super admin (reason + code), links between an entry and its reversal; receipt / voucher / reversal reprint page (`/transactions/receipt?no=`) | Send receipt by SMS |
| Edit member | ✅ only changed fields + reason, relation and state as selects, change history | — |
| Deactivate member | ✅ checks from the API, settlement estimate from balances | Interest, payout, OTP, deactivating itself ("not available yet") |
| Settings → My profile / Security / Notifications | ✅ profile save, change password, sign-in alerts, top-up OTP (super admin), signed-in devices with sign-out, notification choices (SMS column disabled) | Profile photo |
| Settings → Society settings | ✅ all sections incl. collection target, saved feedback with who/when | — |
| Settings → Daily limit rules | ✅ load/save, role table with active staff counts | — |
| Loans register | ✅ KPIs, portfolio health (counts and amounts), tabs with counts, search / scheme / issued filters and paging (server-side), Export CSV; New loan only for `loans.create` | — |
| New loan | ✅ live borrower card (eligibility, problems), live guarantor checks, schemes / tenures / EMI days / fee and shares from the API, Save draft (`?draft=` reopens it), submit with the API's field errors | Document uploads (paper file for now) |
| Loan details (overview, schedule, guarantors) | ✅ header figures by stage, actions by permission (continue draft, block funds, approve with a code, reject with a reason, issue, Collect EMI, Foreclose, Statement CSV), terms, repayment progress, projected / real schedule with paid / part paid / overdue, guarantors and their blocks, activity | Documents tab ("uploads come later") |
| Block guarantor funds | ✅ each guarantor's deposit accounts with what is free, pre-filled (FD → RD → SB → CD), API errors per account | — |
| Issue loan | ✅ checks, payout to savings / NEFT (reference) / cash (daily limit box + Request more limit), first EMI, schedule, amount after fee and shares, DSB voucher | Issue date is always today; agreement / documents checks point to the paper file |
| Loan transactions | ✅ issue and EMIs with the split, late (penal) and reversed rows, totals, receipt panel, EMI reversal by the super admin with a code | Send receipt by SMS |
| Collect EMI / Foreclose dialogs | ✅ what is due (overdue, penal, most that can be paid), cash (limit box) / UPI; payoff quote and collection (from savings, NEFT, UPI, cash) | — |
| Repayments | ✅ due this month / overdue / received with counts, search, total, Collect, Export CSV | — |
| Guarantors | ✅ KPIs, tabs with counts, scheme and search filters, Notify all (letters), export | SMS to guarantors |
| Recovery Map | ✅ overdue loans oldest first, overdue and outstanding amounts, NPA label, guarantors | Map / locations |
| Audit Log | ✅ from the API: actions in words, Who with role (or "Automatic"), Record, Module, OTP badge, Device; search, Module and OTP filters, server-side paging, Export (CSV of the filters, itself logged) | Date filter (the API has from / to) |
| Search (top bar + /search) | ✅ from the API: quick results 5 per group with counts, results page with tabs and counts, branch and date filters, recent searches (this browser); groups you can't see are hidden | — |
| Help & support | ✅ New ticket (categories, the API's errors incl. Aadhaar numbers), My tickets (all tickets for the super admin) with status and replies, ticket dialog with the thread, Reply, Status (super admin); `?ticket=` opens one from a notification | Articles, videos, system status (static) |
| Reports library | ✅ 16 reports from the API by category with search, Last run, Open (screen) and Download / CSV (straight away, or a dialog for date / range / member / loan / days with the API's errors), export history with the files | Scheduled reports (button → "coming later") |
| Uploads: Register member, New loan, Add staff, member Documents card, loan Documents tab, My profile photo | ✅ files upload when chosen (Uploading… → Uploaded, the API's reason when refused), ids sent with the form; Documents cards list each kind with View / Replace / Remove and "Missing"; member photo in the profile header; profile photo Add / Change / Remove | Webcam capture |
| Notifications bell (top bar) + "View all" page (`/notifications`) | ✅ unread badge (refreshed every 30 s and on open), All / Unread / Approvals / Loans chips with counts, Today / Yesterday groups, opening an item marks it read and goes to its screen, Mark all as read, inline Decline / Approve (→ Daily Top-up approval) for extra-limit requests; page with tabs and paging | — |
| Day book (+ Cash book = `?heads=cash`) | ✅ date list with status, branch / staff / head / cash-only filters (in the URL), cash cards (opening carried from the previous day, receipts and payments with the cash part, closing counted / expected), entries + Show all, totals by head, sign-off, **Count cash** dialog (difference needs a note), **Approve day book** and **Reopen day** with the approval code, Excel (CSV from the API), Print / PDF (browser print) | — |

## 3. Skipped for now (pick these up later)

| ID | What was skipped | Why | Unblocked by |
|---|---|---|---|
| SKIP-AUTH-1 | One login identifier format. Login accepts **both** username and staff ID (`STF-004`), any case | Decision D13 / PRD §14 Q1 is open | Answer to Q1 |
| SKIP-AUTH-2 | Office-network-only login. (Login hours: done in module 4; society inactivity timeout: done in module 5.) The flag is stored per staff member but not enforced: neither Add staff nor Settings has a place to enter the office's IP addresses | No design for office networks | A design for it, or drop the option |
| ~~SKIP-AUTH-3~~ | ~~New-device sign-in alerts and the "Where you're signed in" list~~ | **Done in module 5** (city name: SKIP-SET-6) | — |
| ~~SKIP-AUTH-4~~ | ~~Change password, forced change at first login, admin password reset~~ | **Done in module 4** | — |
| SKIP-STAFF-1 | (Data now in `GET /limits/today` and `/limits/staff/:no/history` — the frontend merges it into the Staff list / profile.) Staff list limit columns (today's limit, used, remaining, status "Limit exhausted / Not topped up / Can't post cash"), the On duty / Limit exhausted / Not topped up / Off today tabs, KPI "Today's limit allotted / used", profile "Limit history" tab and "Top-ups given today" / "This month" KPIs | All come from daily limits and top-ups | Module 9 |
| ~~SKIP-STAFF-2~~ | ~~Staff photo and Aadhaar/PAN copy uploads on Add staff~~ **Done in module 13** (webcam capture is an upload for now) | — | — |
| SKIP-STAFF-3 | "Approvals pending" KPI on the staff profile | Needs the approvals flows | Modules 9/10 |
| SKIP-STAFF-4 | "Off today / On leave" duty status | No attendance or leave data in the PRD | Ask the society if needed |
| SKIP-FE-1 | Edit staff screen (API `PATCH /staff/:staffNo` is ready; the frontend has no edit screen yet) | Not designed in Figma | Design + frontend  **Done 27 Dec (FE-44).** |
| SKIP-FE-2 | Re-opening a saved Add-staff draft (`?draft=`) in the frontend (save works) | Frontend work | Frontend |
| ~~SKIP-FE-3~~ | ~~Settings screens still use the mock~~ | **Connected 3 Dec** (FE-7…FE-11 done on the jsk-fe branch `backend-integration`) | — |
| SKIP-FE-4 | "Keep me signed in on this device" has no effect (sessions last up to 12 h) | Not in the plan's session rules yet | Decide with the society |
| SKIP-FE-5 | `npm run lint` in jsk-fe crashes (`hermes-parser` files missing) and `tsc` stops at `node_modules/@types/node/process.d.ts`, which is **cut off half-way** (so it never reports errors in our code). Until a reinstall, the frontend is type-checked with a temporary tsconfig that points at jsk-be's intact `@types/node` (all 175 source files pass) | Broken local `node_modules` (pre-existing); a clean `npm install` should fix it | Reinstall jsk-fe dependencies |
| SKIP-AUTH-5 | Member portal login (member ID + mobile + SMS OTP) | Portal scope (PRD §14 Q10) and SMS provider (D7) are open | Answers to Q10 and D7 **Done 28 Dec (DEC-27): account no + mobile + code (SMS/email), read-only portal.** |
| ~~SKIP-AUTH-6~~ | ~~Step-up approval OTP bound to an action/record/amount~~ | **Done in module 8** (`ApprovalsService`; loans, top-ups, deactivation and day end register their own actions) | — |
| SKIP-AUTH-7 | ~~Request rate limiting~~ on sign-in (**done**, Dec 2026: `SIGN_IN_LIMIT_PER_15_MIN` per IP on login, code verify and resend). Still skipped: a CSRF double-submit token (the session cookie is SameSite=Lax on one origin through the Vercel proxy, which already blocks cross-site form posts) | — | Before a public go-live |
| SKIP-AUTH-8 | Session cache in Redis | Sessions are read from Postgres; fine at this size | Only if needed |
| ~~SKIP-DASH-1~~ | ~~Cashier "Today's work limit" card~~ | **Done in module 9** (`workLimit`, `/limits/me`, `/limits/requests`) | — |
| SKIP-DASH-2 | Cashier to-do list (KYC documents missing, passbook ready to print, overdue follow-up) | Needs member documents, passbook printing and recovery data | Modules 6, 7, 10 |
| SKIP-DASH-3 | Branch-level dashboards (does a branch manager see only their branch?) | D16 / PRD §14 Q12 open. Society-wide figures for now; the cashier view is already branch-scoped | Answer to Q12 |
| ~~SKIP-DASH-4~~ | ~~Business date from day-end close~~ **Closed 23 Dec 2026 by DEC-01:** "today" is the India calendar date by decision; an approved day is locked | — | — |
| ~~SKIP-DASH-5~~ | ~~Collection-efficiency target as a society setting~~ | **Done in module 5** (`targets.collectionTargetBp`; the frontend has no field for it yet) | — |
| ~~SKIP-INFRA-1~~ | ~~S3 and a local S3 stand-in container~~ **Done in module 13** (DEC-11): S3 driver + S3Mock in docker-compose; AWS steps in `docs/AWS-SETUP.md` | — | — |
| ~~SKIP-INFRA-2~~ | ~~BullMQ worker process and queues~~ **Done in module 12** (DEC-07): one queue, job schedulers, `dist/worker.js` | — | — |
| SKIP-INFRA-3 | Production Dockerfile, production compose, Caddy, backups to S3 | Deployment phase | Before go-live |
| SKIP-INFRA-4 | ESLint/Prettier configuration | Type checking (`npm run typecheck`) runs in the build | Any time |
| SKIP-INFRA-5 | ~~Database pool resilience~~ (**done**, Dec 2026: 10 s connect timeout, idle recycling, TCP keep-alive, idle-client errors logged instead of crashing — needed for Neon, which drops idle connections when it suspends). Still open: logging the pg `cause` in HttpExceptionFilter | — | Next hardening pass |
| SKIP-INFRA-6 | Flaky tests on the local Docker setup (29 Dec 2026) | The full suite sometimes fails 1–9 tests that pass when their file runs alone, mostly ~10.9 s (the 10 s pool wait) or email/worker tests: `staff` "still creates the account when the email server is down", `notifications` "the real worker…" and "an email that fails is retried…". Same failures with and without DEC-31, so not caused by it. To investigate: what holds connections/locks between files (shared Redis queues, BullMQ repeat jobs, SMTP timeouts). |
| SKIP-DATA-1 | Members, accounts, loans and transactions tables have only the columns the dashboard needs | Each module adds its own columns with its own migration | Modules 6–10 |
| ~~SKIP-SET-1~~ | ~~Profile photo on My profile~~ **Done in module 13** (Add / Change / Remove; `photoUrl` from the files API) | — | — |
| SKIP-SET-2 | Rate history with effective dates. Only the current rate is stored; loans and accounts copy the rate when created, and every change is in the audit log | Matters only if savings interest for one quarter spans a rate change | Module 7 decides |
| SKIP-SET-3 | FD rate bands (1–3 years, 7.25–7.75%): one "Fixed deposit (2 years)" rate for now | PRD §14 Q6 open | Answer to Q6 |
| SKIP-SET-4 | Member SMS switches (after every transaction, EMI reminder) are stored but nothing is sent | No SMS provider/DLT yet (D7) | Module 12 + DLT |
| ~~SKIP-SET-5~~ | ~~Notification preferences are stored; nothing is delivered from them yet~~ **Done in module 12**: in-app / email follow each person's choices | — | — |
| SKIP-SET-6 | City name in "Where you're signed in" and in alerts (only browser · OS and IP) | Needs a GeoIP database file | Any time (MaxMind GeoLite2 is free) |
| SKIP-SET-7 | Closing a branch only checks staff; members and accounts based there aren't checked yet | Those tables get their APIs later | Modules 6–7 |
| SKIP-SET-8 | Cash-deposit cap as a setting (D6 says "configurable"); only the cash payout cap (₹20,000) is a setting now | Off by default (D6: cash deposits allowed) | Module 8 |
| ~~SKIP-DEP-1~~ | ~~Countersign of large withdrawals~~ | **Done in module 8** | — |
| ~~SKIP-DEP-2~~ | ~~Reversals~~ | **Done in module 8** for deposits, withdrawals, fees and shares (SKIP-CASH-2 for the rest) | — |
| SKIP-CASH-1 | ~~Messages to approvers~~ (**done in module 12**: "Large withdrawal needs your countersign" in-app + email). Still skipped: the SMS receipt to the member after each transaction | SMS needs the society's DLT registration | DLT + an SMS provider (backend plan §2) |
| SKIP-CASH-2 | Reversing disbursals, interest and closure payouts → `REVERSAL_NOT_SUPPORTED`. (**EMIs: done in module 10**, except the payment that closed a loan — SKIP-LOAN-5) | Interest jobs; un-issuing a loan needs a rule | Module 12, SKIP-LOAN-5 |
| SKIP-CASH-3 | Receipt as a PDF (`/receipt.pdf`) and "send receipt by SMS" | The browser prints the receipt page; PDFs come with Reports | Module 14 |
| SKIP-CASH-4 | Cheque clearing (`pending_clearance`: a cheque deposit counted only after it clears) | Not in the PRD flows; cheques post at once like the mock | Ask the society |
| SKIP-CASH-5 | Branch scope on the register (everyone sees every branch) | Branch scoping is open (backend plan §4.4 ⚖) | Decision on branch scope |
| SKIP-LIM-1 | Morning preparation at "Prepare the morning top-up at" (pre-filled from yesterday), the 90% warning and "limit used up / request" messages to the super admin, the SMS to staff after a top-up | Scheduled jobs and notifications. "Copy yesterday's limits" works on the screen (the data is in `/limits/today`) | Module 12 |
| SKIP-LIM-2 | "Unused limit carries forward" and the 9 PM / 6 AM reset times: limits are per India calendar day (midnight) | DEC-01 keeps the calendar date, so this is now only a limits feature (a limit "day" that doesn't match the calendar day) | When the society asks for it |
| SKIP-LIM-3 | Demo data has no limits or top-ups (every cashier starts "not topped up" until the super admin tops up) | The demo's transactions would need matching usage per person per day | Only if wanted for demos |
| SKIP-DEP-3 | Interest posting (savings quarterly, RD/FD), RD auto-debit from savings, compulsory deposit auto-debit on the 10th, FD maturity (renew / pay out) | Scheduled jobs (BullMQ) | Module 12 |
| SKIP-DEP-4 | Daily work limits when posting cash (used + amount ≤ limit, largest single entry) | Daily limits module | Module 9 |
| SKIP-DEP-5 | Closing an account / closure requests. (Liens as records: **done in module 10**, `account_liens`) | Deactivation settlement | Later |
| ~~SKIP-DEP-6~~ | ~~Business date from the day book~~ **Closed 23 Dec 2026 by DEC-01** (postings use today's India date; closed days are locked) | — | — |
| SKIP-SEARCH-1 | Trigram index (`pg_trgm`) for fuzzy / faster name search | Plain ILIKE is fast enough at this size (DEC-14) | If search gets slow (>300 ms) |
| SKIP-HELP-1 | Help articles, video walkthroughs and the system-status chart stay static content in the frontend | No content management in the PRD; articles are written once | If the society wants to edit them |
| SKIP-HELP-2 | Attachments on tickets (screenshots) | Not in the dialog | A request for it |
| SKIP-AUDIT-1 | Tamper-evident hash chain on the audit log (backend plan, optional) | The table already refuses UPDATE / DELETE (trigger) | If the auditors ask for it |
| SKIP-REP-1 | Scheduled reports (the library's "Scheduled reports" button) | No design (gap G11); the worker could run them | A design + who receives what **Done 28 Dec (DEC-26).** |
| SKIP-REP-2 | TDS deducted and Form 15G/H in "Interest & TDS" (the report shows the interest credited; TDS is 0, 15G/H "Not recorded") | TDS isn't computed and 15G/H isn't captured (gap G19); interest posting itself is SKIP-DEP-3 | Society's TDS rules |
| SKIP-REP-3 | Expense vouchers (salaries, rent, office expenses) and bank deposits/withdrawals of the society's own cash, so P&L and the balance sheet are complete | No screen for them in the PRD | A design for society expenses |
| SKIP-REP-4 | Year-end closing entries and transfer of the surplus to the reserve fund (the balance sheet shows the running surplus) | Accounting rule for the society | Society's CA |
| SKIP-FILES-1 | Generated PDFs stored as files: receipts, sanction letter, payoff letter, guarantor overdue letter, passbook print, member statement (they print from the browser today) | Needs a PDF renderer (headless Chromium or @react-pdf) and layouts approved by the society | When the society shares its letter formats |
| SKIP-FILES-2 | Loan issue checklist requiring the signed agreement to be uploaded (it still points to the paper file) | The PRD lists it, but issuing would then block whenever the scanner is unavailable | Ask the society |
| SKIP-FILES-3 | Webcam capture of the staff photo (Add staff shows an upload tile) | Upload covers it | A request for webcam capture |
| SKIP-NOTIF-1 | SMS (and WhatsApp) as a channel: staff SMS column stays hidden; member and guarantor messages (receipts, EMI reminders, overdue notices) | Needs DLT registration, a sender header and approved templates (backend plan §2, §8) | DLT + provider keys in `.env` |
| SKIP-NOTIF-2 | Brevo daily budget (300/day): count emails and warn the admin at 80 % | Not needed at today's volume (~50–100 a day) | Before go-live on the Brevo free plan |
| SKIP-NOTIF-3 | Older emails still sent directly in the background (sign-in alerts, temporary passwords, email-change notices), not through the outbox | They worked before module 12; moving them adds no feature | Any time (small change) |
| SKIP-DAY-1 | Day book and cash count **per branch** (one book and one count for the whole society now; branch is a filter) | One sign-off in the UI; branch scoping (D16) is open | Answer to D16 / "does each branch count its own cash?" |
| SKIP-DAY-2 | Note-wise cash count (denominations ₹500 × n …) | No field in the UI | A design for it |
| SKIP-DAY-3 | Booking a count difference as a "cash short / excess" voucher (the difference is recorded with a note only) | Needs the society's accounting rule (who bears a shortage) | Ask the society / CA |
| SKIP-DAY-4 | Holiday calendar (which dates are working days) | Not needed with DEC-01: a day without entries simply has nothing to count | Only if strict business dates come back |
| ~~SKIP-MEM-1~~ | ~~Collecting the registration fees~~ | **Done in module 7** (`POST /members/:memberNo/fees`). Whether a savings account also opens at registration is still PRD §14 Q4 (it can be opened any time with `POST /accounts`) | — |
| SKIP-MEM-2 | ~~Document uploads at registration~~ (**done in module 13**: photo, signature, Aadhaar, PAN; the member profile has a Documents card; the closure request can be uploaded there). Still skipped: the closure request inside the Deactivate flow, which waits for deactivation itself (SKIP-MEM-3) | Deactivation is skipped | SKIP-MEM-3 |
| SKIP-MEM-3 | Deactivation itself: settlement with interest, payout (NEFT/cash ≤ ₹20,000), closing accounts, super admin OTP. Only the checks exist | Needs deposits interest, posting and approval OTP | Modules 7–8 + SKIP-AUTH-6 **Done 28 Dec (DEC-24).** |
| ~~SKIP-MEM-4~~ | ~~Member passbook~~ | **Done in module 7** (from the ledger) | — |
| SKIP-MEM-5 | Re-KYC that changes name, date of birth, Aadhaar or PAN ("re-KYC due" can be cleared with a check; identity fields stay locked) | Not designed (gap G13) | Design |
| SKIP-MEM-6 | Automatic "dormant" after 12 months without activity | Scheduled job | Module 12 |
| SKIP-MEM-7 | ~~Nominee date of birth, mobile and share %, marital status, alternate mobile~~ (**done**, Dec 2026 sync: the new registration form captures them, up to 4 nominees with guardians) | Not on the forms (gap G17) | Frontend |
| SKIP-MEM-8 | Members list bulk actions (Send SMS, Export selected), Import, row ⋯ menu | Not designed (gap G8) | Design **Import and the row ⋯ menu done (DEC-25, FE-44); bulk SMS waits for the DLT sender ID.** |
| SKIP-MEM-9 | ~~"New member waiting for approval" to approvers~~ (**done in module 12**). Still skipped: the welcome SMS on approval | DLT | DLT + an SMS provider |
| ~~SKIP-LOAN-1~~ | ~~Documents on a loan application~~ **Done in module 13**: application form and income proof on New loan; the Documents tab adds guarantor consent and the signed agreement. The sanction letter as a generated PDF: SKIP-FILES-1 | — | — |
| SKIP-LOAN-2 | ~~"Loan waiting for approval" to approvers~~ and the decision back to the loan officer (**done in module 12**). Still skipped: SMS to guarantors when their funds are blocked / released and to the borrower at issue / closure | DLT | DLT + an SMS provider |
| ~~SKIP-LOAN-3~~ | ~~The morning job: automatic guarantor notices at 30 days overdue~~ **Done in module 12** (DEC-10): the 11 AM scan records letter notices when the Society switch is on | — | — |
| SKIP-LOAN-4 | Demo loans have no lien rows, so the Guarantors register shows ₹0 blocked for them (new loans block normally) | Demo data predates liens | Only if wanted for demos |
| SKIP-LOAN-5 | Reversing a disbursal (un-issuing a loan) and reversing the payment that **closed** a loan (refused with `LOAN_NOT_RUNNING`: the liens were already released) | Needs a rule for re-blocking guarantor funds and cancelling the schedule | Ask the society |
| SKIP-LOAN-6 | Recovery list location (map pin): `location` is always null | PRD §5.22: how and when a location is recorded is open | Answer + design |
| SKIP-LOAN-7 | ~~Loan top-ups~~ (**done**, Dec 2026 sync: part-payment and top-up). Still skipped: restructuring, NPA write-off, moratorium | Not in the PRD flows | Ask the society |
| SKIP-MEM-10 | Bank name from the IFSC (registration has no bank name field; it's optional) | Needs an IFSC lookup (free Razorpay IFSC API) | Any time |
| SKIP-MEM-11 | Opening balances in the members import (existing deposits and loans) | Needs the society's cut-over date and the ledger head for opening entries (DEC-25) | Cut-over date + an "opening balances" GL head |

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
| A19 | Member SMS switches ("after every transaction", "EMI reminder") start **off** until the society turns them on (needs DLT); "Alert guarantors at 30 days overdue" starts on (letter/in-app); branch cash summary off (as in the mock) | Society settings |
| A20 | Staff notification defaults use **email** where the mock had SMS (D7); SMS isn't offered to staff | Notification preferences |
| A21 | The "Large withdrawal (over ₹50,000)" alert uses the same amount as "Withdrawals needing manager approval" | Notification preferences |
| A22 | Every role sees the same five notification events; the Notifications module decides who actually receives each one | Notification preferences |
| A23 | "Change it every 90 days" is a reminder only; passwords don't expire | Security & login |
| A24 | Start page choices are only pages the person can open: Members needs members.view, Loans needs loans.view, Transactions needs cash.post or reports.view | My profile |
| A25 | Hindi is listed but can't be chosen yet ("coming soon") | My profile |
| A26 | Changing your own email works at once and a notice goes to the old address. Role and branch are changed only by the super admin | My profile |
| A27 | ⚖ Rate and fee changes apply from the moment they're saved, to new loans/deposits/fees only (loans and accounts keep the rate they were opened with). A new share value applies to new share purchases only | Society settings |
| A28 | A person's first-ever browser doesn't trigger an alert; any later new browser does (if alerts are on). Browsers are recognised by a 400-day cookie, so clearing cookies counts as a new device | Sign-in alerts |
| A29 | A branch with staff based there (active or disabled) can't be closed; branch codes never change | Branches |
| A30 | Daily limit rule changes apply from tomorrow's top-up (`appliesFrom`); Data Entry's default limit is fixed at ₹0 | Daily limit rules |
| A31 | The inactivity setting applies at once to everyone already signed in (idle time counts from their last activity) | Security |
| A32 | ⚖ The managing committee's decision is **recorded in the app** by staff with `members.approve` (super admin, branch managers): meeting date + resolution no. → active; or rejected with a reason (PRD §14 Q3) | Members |
| A33 | ⚖ Registration leaves KYC **pending** even though the registering staff ticks the declaration; someone with `members.approve` records that the originals were checked, and approval needs that first | Members |
| A34 | Rejected applications leave the register (status filter "rejected"); refunding their fees is for the Cash module | Members |
| A35 | Member numbers continue after the highest existing one, starting at JSV-M-1001; after 9999 they get 5 digits (JSV-M-10000) | Register member |
| A36 | List "All" = active + pending approval + dormant. "Needs staff action" = pending approval or KYC pending / re-KYC due. "New" = joined in the last 30 days. The deposits column excludes share capital | Members list |
| A37 | A new member belongs to the registering staff member's branch | Register member |
| A38 | PAN is shown masked (XXXXXX234K) to everyone, like Aadhaar; full numbers are never returned | Profile |
| A39 | ⚖ The same Aadhaar or PAN can't be registered twice, even if the earlier membership was closed (re-joining needs a rule) | Register member |
| A40 | Nominal members also buy at least 1 share (as the form does); at most 500 shares at registration | Register member |
| A41 | Chart of accounts: Cash in hand, Bank, Loans to members, Member savings, Compulsory deposits, RD, FD, Share capital, Interest on loans, Penal interest, Fees, Interest on deposits. UPI, cheque and NEFT go through "Bank"; a transfer or auto-debit with a source account moves money between the member's own accounts | Ledger |
| A42 | Receipt numbers: RCPT-2026-27-000123 for money in, PAY-2026-27-000045 for money out, restarting each financial year (1 April), society-wide (not per branch) ⚖ | Receipts |
| A43 | Deposits at the counter go to savings, compulsory thrift or RD; FDs and shares get money only when opened / at registration. Withdrawals only from savings | Record payment |
| A44 | One open savings account per member; accounts open only for **active** members (registration fees open the CD and share accounts while approval is pending) | Accounts |
| A45 | RD instalment day = the opening day (the 28th at most); RD 12–60 months, FD 12–36 months; RD/FD rates come from the RD scheme and the single "Fixed deposit (2 years)" scheme (SKIP-SET-3) | Accounts |
| A46 | Deposits screen "Total deposits" = savings + RD + FD; compulsory deposits and share capital are "member capital" | Deposits screen |
| A47 | A reversal covers the **whole receipt** (everything posted together, e.g. the four registration-fee lines), and reversing a fees receipt makes the fees due again. A reversal can't itself be reversed (post a fresh entry) ⚖ | Reversals |
| A48 | Large withdrawals: the amount is **held** while it waits (it can't be paid out twice); the PAY voucher is numbered and dated the day it is countersigned; the person who entered it can't countersign it; `withdrawals.approve` (branch manager, super admin) countersigns ⚖ | Countersign |
| A49 | Declining a held withdrawal needs a reason but no code (nothing moves); reversing needs the super admin's code | Countersign, reversals |
| A50 | Register KPIs cover the last 30 days including today; "Needs attention" counts every pending entry whatever its date, and failed ones in the window | Transactions |
| A51 | Demo receipt numbers carry the date (`RCP-261112-019`); real ones are `RCPT/PAY/REV-2026-27-000123` (A42) | Demo data |
| A52 | A staff member's limit "Counts against the limit" switches can only *excuse* kinds the society rule counts (they never add kinds); loan payouts follow the society rule only | Daily limits |
| A53 | A largest-single-entry of ₹0 on a staff profile means "no separate cap" (the daily limit still applies); turning enforcement off also lifts the single-entry cap, but usage is still recorded | Daily limits |
| A54 | Countersigned withdrawals use the limit of the person who entered them, on the day they are countersigned; reversing a counted entry gives that day's limit back to whoever entered it | Daily limits |
| A56 | ⚖ A member may borrow up to **3.5 × their deposits** (savings + compulsory + RD + FD, not shares), capped by the scheme maximum; at least ₹5,000; whole rupees | New loan |
| A57 | ⚖ One running loan per member (applied, waiting for funds or approval, ready to issue, or active); drafts don't count | New loan |
| A58 | ⚖ The borrower must be **active with KYC verified**. A guarantor must be another active member with fewer than **3** running guarantees and enough **free** deposits (balance − blocked − held) for their block. The scheme says how many guarantors (Personal 2, Education 1, …) | New loan |
| A59 | ⚖ Each guarantor blocks **20% of the loan** from their deposits; a block can be split across their accounts | Block funds |
| A60 | Blocks are lien rows (`account_liens`) **and** the account's `blocked_paise` (what every "available" figure already subtracts); rejecting, closing or foreclosing a loan releases them all | Block funds, closure |
| A61 | ⚖ Approval by `loans.approve` (branch manager, super admin) with their approval code; rejecting needs a reason (5+ characters) but no code | Approval |
| A62 | ⚖ Issue needs `loans.view` + `cash.post`. Processing fee **1% (at least ₹250)** and **5 shares** bought from the loan; both come off the payout. Cash payouts stay within the ₹20,000 payout cap and use the daily limit; vouchers are `DSB-2026-27-000001` | Issue loan |
| A63 | ⚖ EMI day is the 5th, 10th or 15th; the **first EMI is on that day of the next month** (a loan issued on 12 Nov pays first on 5 Dec, with a full month's interest); reducing-balance EMI from the scheme rate (`emi.ts`) | Schedule |
| A64 | ⚖ A payment pays **penal, then interest, then principal, oldest instalment first**; penal is **2% a month by the day** on what is overdue, charged when collected (not accrued). No foreclosure charge (₹0: the PRD shows "none after 6 EMIs" but never the charge before that). A loan is **overdue** from the day after a due date and **NPA after 30 days**. Interest to date on a foreclosure is by the day (30-day month) since the last due date | EMIs, foreclosure |
| A66 | ⚖ Business date = **India calendar date**; once the day book is approved, the date is **closed**: no posting of any kind (`DAY_CLOSED`) until the super admin **reopens** it with a reason and a code, and only **today** can be reopened (DEC-01) | Every posting, day end |
| A67 | ⚖ **One day book per date for the whole society** (all branches), one cash count, one approval (DEC-02) | Day book |
| A68 | ⚖ The day book lists entries that moved money: completed ones, and ones reversed later (flagged "reversed"); the reversal is a payment/receipt on the day it was posted, under the head of what it undid. Held withdrawals appear on the day they are countersigned | Day book |
| A69 | ⚖ **Opening cash** = cash ledger balance at the start of the day; **expected closing** = opening + cash in − cash out (UPI / NEFT / transfers are in the receipts and payments totals, not in cash). A count that doesn't match needs a note; it isn't booked as a voucher (DEC-03) | Cash cards, sign-off |
| A70 | ⚖ Counting: `reports.view` + `cash.post` (cashiers, accountants, branch managers, loan officers), again until approved, also for a past day that isn't closed; approving and reopening: **super admin** with a code (the super admin may approve their own count). Approval is refused if entries arrived after the count (DEC-04, DEC-05) | Permissions, day end |
| A71 | ⚖ A large withdrawal waiting for a countersign is announced to everyone with `withdrawals.approve` (branch managers, super admin) except the person who entered it | Notifications |
| A72 | ⚖ "New member waiting for approval" → everyone with `members.approve`; "Loan waiting for approval" (after guarantor funds are blocked) → everyone with `loans.approve`; the approval / rejection → the staff member who created the loan | Notifications |
| A73 | ⚖ Extra-limit requests and limit warnings (when a cashier crosses the rules' "warn at %" and again at 100 %) → whoever may top up (`limits.topup`: the super admin); the answer and every top-up → the staff member | Notifications |
| A74 | ⚖ Day book counted → the super admin ("ready — closing cash matched"); day book approved → the cashier who counted | Notifications |
| A75 | ⚖ Overdue scan at **11:00** (loans at least the Society setting's days behind, 30) → `loans.approve` holders + recovery agents; daily summary at **19:00** to every active staff member (email by default, own entries and limit; society totals and waiting approvals for those with the society dashboard); branch cash summary to branch managers at the Society settings time, only when switched on | Daily jobs |
| A76 | ⚖ Documents are **optional at the API** (the screens ask for them; the PRD marks them required): a registration or loan isn't blocked when the scanner isn't working; anything missing shows "Missing" on the Documents card and can be uploaded later. Add staff keeps its own rule: the Aadhaar and PAN copies before creating the account | Uploads |
| A77 | ⚖ Limits from PRD §8: registration documents and photos **2 MB**, loan and closure documents **5 MB**; photos JPG / PNG, others PDF / JPG / PNG; the file's real type is checked, not its name | Uploads |
| A78 | ⚖ A new upload replaces the current one of the same kind (the old one is kept as "replaced"); removing marks it deleted but keeps it; only an upload whose form was never saved is deleted for good (after 24 h). Viewing an Aadhaar or PAN copy is audited every time; photos and loan papers are not | Documents |
| A79 | ⚖ Everyone with `reports.view` (super admin, branch manager, cashier, accountant, loan officer) can open the library and download any report, accounts reports included | Reports |
| A80 | ⚖ Report defaults: date = today; ranges = 1 April of the financial year → today; FD maturity = 30 days; member statement needs the member; loan ledger without a loan = every issued loan | Reports |
| A81 | ⚖ Trial balance / balance sheet "as on" a date include that date's entries; profit & loss covers the range; the balance sheet shows income − expenses to date as "Surplus" until year-end closing exists | Accounts reports |
| A82 | ⚖ Report files are kept (export history) so the same figures can be downloaded again; old ones can expire by an S3 lifecycle rule (AWS-SETUP.md) | Exports |
| A83 | ⚖ Tickets are handled **inside the product by the super admin** (DEC-13): anyone raises; the super admin sees all, replies and sets In progress / Planned / Resolved; a reply from the raiser reopens a resolved ticket; text with a 12-digit Aadhaar-like number is refused | Help desk |
| A84 | ⚖ Search groups follow view permissions: members (`members.view`), loans (`loans.view`), transactions (deposits / withdrawals / repayments view), accounts (`deposits.view` or `members.view`); quick results show 5 per group; at least 2 characters | Search |
| A85 | ⚖ The Audit Log is for the super admin only (`audit.view`); exports go up to 50,000 rows per file | Audit Log |
| A86 | ⚖ Upstream rules (Dec 2026) copied as-is: every scheme 1.5 % a month on the reducing balance; late fee 0.25 % of the whole EMI once after a 15-day grace window (both editable in Society settings); payments clear the late fee, then interest, then principal. Loans already running keep the rate they were issued at | Loans |
| A87 | ⚖ A part-payment or top-up is refused while an EMI is due, overdue or part paid ("collect it first"); a part-payment is taken on today's business date (no back-dating, the day book locks past days) | Loans |
| A88 | ⚖ Top-up: EMI day 5th / 10th / 15th / 20th; first EMI on that day in the next due month, never today or earlier; new tenure from the scheme's tenures; payout only to the borrower's savings; the figures are worked out again at approval (an EMI may have been paid since the request); a new request replaces a pending one | Loans |
| A89 | ⚖ Part-payments and top-up payouts can't be reversed yet (`REVERSAL_NOT_SUPPORTED`, like disbursals) | Corrections |
| A90 | ⚖ Account number = "10" + the member number padded to 4 digits (first member 100001); past 9999 the number simply grows (1010000). Existing `JSV-M-0412` numbers became `100412` (migration 0017) | Members |
| A91 | ⚖ The registration receipt is taken with the registration (one form): the registration fee and passbook fee are fee income, the **monthly deposit opens the savings account**, the first compulsory deposit goes to the CD account; ₹0 lines post nothing. Staff without cash permission who pick Cash register the member and leave the receipt to the counter (`POST /members/:no/fees`, from the typed amounts) | Members |
| A92 | ⚖ Members registered before fees were typed collect the old receipt without shares: the society's registration fee, the first compulsory deposit and the passbook fee (no monthly deposit) | Members |
| A93 | ⚖ The introducer must be an active member; the admission date can't be in the future; documents stay optional at the API (A76); scans up to 5 MB, photo and signature 2 MB | Members |
| A94 | Closing interest (deactivation) | Savings, compulsory and recurring deposits earn interest on each day's closing balance at the account's rate / 365, from the later of the opening date and the last interest credit up to the closing day |
| A95 | Closing interest on fixed deposits | Closed before maturity: simple interest from the opening date at the rate minus 1%. After maturity: the full rate up to the maturity date, nothing after it |
| A96 | Closure charges | None. Old share-capital accounts are refunded at their balance without interest |
| A97 | Final payout | All accounts are paid by the same mode on one PAY voucher; a bank transfer is made outside the app and recorded with its UTR; only the super admin approves |
| A65 | Collecting EMIs and foreclosing need `repayments.create` + `cash.post` (cashiers, accountants, loan officers, recovery agents, branch managers, super admin); "Notify all" guarantors needs `loans.edit`; the Recovery list needs `repayments.view` | Permissions |
| A55 | Branch managers (when allowed) top up staff of their own branch, never themselves, up to the "branch manager cap" in total per day; the daily maximum per person still applies | Daily limits |

## Frontend changes needed (record for the frontend team)
| ID | Screen | Change |
|---|---|---|
| FE-1 | Add staff, My profile | **Email required** (OTP channel); helper text "Sign-in codes are sent to this email" |
| FE-2 | Login | After OTP, if `mustChangePassword` is true, go straight to a change-password screen (`POST /auth/password/change`); every other call returns `403 PASSWORD_CHANGE_REQUIRED` until then |
| FE-3 | Add staff | Send codes, not labels: role `CASHIER`, gender `male`, employment `probation`, login hours `tue_sun_10_19`, dates `YYYY-MM-DD`, money in paise; use `GET /staff/form-options` for the lists, next staff ID and role defaults |
| FE-4 | Add staff | Aadhaar text → "Stored encrypted; only the last 4 digits are ever shown"; temporary password text → "Shown once here and emailed" |
| FE-5 | Add staff | "Photo / Aadhaar & PAN copies" can't be required until uploads exist (module 13) |
| FE-6 | Login | Show the API's messages for `OUTSIDE_LOGIN_HOURS`, `TEMP_PASSWORD_EXPIRED`, `ACCOUNT_LOCKED`, `ACCOUNT_DISABLED` |
| FE-7 | Settings → Notifications | Disable the SMS column (`channels[].available` is false for SMS) |
| FE-8 | My profile | Send codes: `language: 'en'`, `startPage: 'members'` (not `/members`); list start pages from `options.startPage`; Email required with the "sign-in codes are sent here" text (FE-1) |
| FE-9 | Society settings | Money in paise, rates in basis points; send only the sections that changed; show "Saved" from `updatedAt`/`updatedBy` (gap G16); lock "Ask for an OTP on every login" on; a field for the collection target if wanted |
| FE-10 | Daily limit rules | Send codes (`'23:59'`, `'09:00'`, `'superadmin'`), money in paise; staff counts come from `roleDefaults[].activeStaff`; show `appliesFrom` |
| FE-12 | Register member | Send codes (gender `male`, relation `sibling` for Brother / Sister, dates `YYYY-MM-DD`), `shares` as a number; optional bank name and locality; use `/members/form-options` for the lists and next ID. The success screen shows "Fees to collect" (no receipt until the Cash module) |
| FE-13 | Edit member | Nominee relation as a select (same codes as registration); add State; send only changed fields + `reason`; show the history from `/changes` |
| FE-14 | Members list | Filters → query params (`status`, `kyc`, `membership`, `joined`, `loans`, `q`), stat cards from `/members/stats`, Export from `/members/export.csv` |
| FE-15 | Member profile | Buttons for `members.approve` (gap G2): "Verify KYC", "Record committee approval" (date + resolution no.), "Reject"; activity from `/activity` |
| FE-16 | Deactivate member | Step 1 from `/deactivation-checks`; settlement and OTP show "not available yet" (SKIP-MEM-3) |
| FE-17 | Staff layout | `SessionGate` keeps the page mounted (hidden) while `/auth/me` loads, and `useSession()` has no permissions until then, so Next.js "instant navigation" validation sees every page and no admin-only data is requested for the wrong person. Member profile tabs set `export const instant = false` (they render only after the member loads) |
| FE-18 | Deposits | Overview `branches` fill the Branch filter (send `branchId`); tab counts from the overview (shown only while no other filter narrows the list); the list is server-side (`page`, `pageSize`); Export = `/deposits/accounts.csv` with the same filters |
| FE-19 | Record payment | Modes are API codes (`cash`, `upi`, `cheque`, `neft`, `transfer` = from the member's own savings with `sourceAccountNo`); amounts in paise; send an `idempotencyKey` per attempt (a double click returns the same receipt); `INSUFFICIENT_FUNDS` → under Amount, `COUNTERSIGN_REQUIRED` → form message; the old mock daily-limit check is gone until module 9 |
| FE-20 | Registration fees | Collect on the success screen or from the profile card (`feesReceiptNo` null); amounts from `/members/form-options` fees × shares; UPI / cheque / NEFT need a reference |
| FE-26 | API client | A 401 whose code starts with `OTP_` (wrong / expired approval code) must not be treated as "session ended" (it used to send the user to the login page) |
| FE-21 | Transactions register | Filters → query params (`period`, `type`, `mode`, `status`, `q`), KPI cards from `/transactions/stats`, net from `netPaise`, row detail from `/transactions/:txnNo`, Export → `/transactions/export.csv` |
| FE-22 | Record payment | `202` with `status: pending_countersign` → "Sent for countersign" (no receipt yet; the amount is held), not an error |
| FE-23 | Countersign (PRD §13 gap) | Pending list = register `status=pending`; OTP dialog: `POST /approvals/challenges {action: 'txn.countersign', recordId}` → 6 digits → `/countersign`; "Decline" with a reason. Hide for the person who entered it (`OWN_ENTRY`) |
| FE-24 | Reverse an entry (§5.20) | Reason (5+ characters) + OTP via `/approvals/challenges {action: 'txn.reverse'}` → `/reverse`; show the `actionText` ("Reverse receipt RCPT-…: 4 entries, ₹750 for …") so the super admin sees everything that will be reversed |
| FE-25 | Receipt reprint | `GET /receipts/:receiptNo`, print "Duplicate copy" |
| FE-27 | Daily Top-up | Data from `/limits/today`; Copy yesterday's limits = fill the table with `yesterday.limitPaise − today.limitPaise` (source `copy_yesterday`); Confirm = `/approvals/challenges {action: 'limits.topup', recordId: batch}` → `/limits/topups`; request cards → Approve (top-up with `requestId`, amount editable) / Decline |
| FE-28 | Record payment, Collect EMI | `LIMIT_*` errors → the "Over your daily limit" box with **Request more limit** (`POST /limits/requests`); show "Your daily limit: ₹x left" from `/limits/me` (cash only) |
| FE-29 | Cashier dashboard, Staff list / profile | Work-limit card from `workLimit`; Staff list columns and the profile's Limit history from `/limits/today` and `/limits/staff/:no/history` |
| FE-30 | New loan | Schemes, EMI days, fee and share rules from `/loans/form-options`; the borrower card from `/loans/eligibility/:memberNo` and each guarantor card from `/loans/guarantor-check/:memberNo`; Save draft = `submit: false`; field errors include `guarantors.0` style keys |
| FE-31 | Block funds | Rows from `/loans/:no/block-options` (each guarantor's accounts with what is free); errors come back as `blocks.0.amountPaise`; totals must equal each guarantor's 20% |
| FE-32 | Loan info / approval | Approve = `/approvals/challenges {action: 'loan.approve', recordId}` → `/approve`; Reject = reason only; stage, guarantors, projected schedule and activity from `/loans/:no` |
| FE-33 | Issue loan | Payout codes `savings`, `neft`, `cash`; fee, shares and net from the loan's `quote`; `LIMIT_*` and cash-cap errors as on Record payment |
| FE-34 | Collect EMI | Amounts from `/loans/:no/due` (`duePaise`, `maxPaise`); the receipt shows `allocation` and `instalments`; over `maxPaise` → "use foreclosure"; foreclosure quote from `/loans/:no/foreclosure` |
| FE-35 | Repayments, Guarantors, Recovery | Tabs → query params; Export → `/repayments/export.csv`; "Notify all" → `POST /guarantors/notify` (letters for now); the recovery map has no locations yet (SKIP-LOAN-6) |
| FE-36 | Loan pages | **Done on the jsk-fe branch `backend-integration` (FE-30 … FE-35).** Next.js keeps the previous page mounted (hidden) after a client navigation, so a page must close its own dialogs before `router.push` (Issue loan does) |
| FE-37 | Top bar bell | **Done on the jsk-fe branch `backend-integration`:** the bell reads `/notifications` (polls the unread count every 30 s); the mock notifications are no longer shown. New page `/notifications` ("View all", no Figma frame) |
| FE-38 | Uploads | **Done on the jsk-fe branch `backend-integration`:** `LiveUploadTile` (uploads on choose), `DocumentsPanel` (member / loan / staff documents), `Avatar src`. The old "keep the copies on paper" notes are gone |
| FE-39 | Reports library | **Done on the jsk-fe branch `backend-integration`:** reads `/reports`; downloads through `/reports/:code/runs`; the mock `statutoryRows` are no longer used. Icons and tones still come from `lib/mock/reports.ts` (looked up by report code) |
| FE-40 | Audit Log, search, Help | **Done on the jsk-fe branch `backend-integration`:** `AuditLogView`, `QuickSearch` / `SearchView` (`useSearch` in `lib/search.ts`; branch filter now uses branch codes), `Tickets.tsx` + `SupportTicketForm`. The mock `searchAll`, mock audit rows and mock tickets are no longer used |
| FE-41 | Whole app (lint rules) | **Done on the jsk-fe branch `backend-integration`.** `eslint-config-next` 16 runs the React Compiler rules. Browser-only values (sessionStorage sign-in attempt, `?reason=`, today's date, "password N days old") are read with `useSyncExternalStore` hooks in `lib/client.ts` (`useIsClient`, `useMinuteNow`, `useToday`), never with `setState` in an effect or `Date.now()` in render. `useApi` derives `loading` from the last finished request instead of setting it in the effect. Forms that react to new data (top-up pre-fill, open account → RD, approval dialog reset) adjust state while rendering. Intended full page loads (CSV downloads from `/api/v1`, sign-in, sign-out, session end) go through `loadUrl()` in `lib/api.ts`. `npm run lint` must stay at 0 errors |
| FE-42 | Upstream sync (Dec 2026) | **Done on the jsk-fe branch `backend-integration`:** the 12 Orgits/JSKCRM commits merged (32 conflicts: our API wiring kept, upstream's wording and layout taken). New screens connected: loan **Part-payment** (`GET/POST /loans/:no/part-payment(s)`; the two choices worked out on screen with `lib/loan.ts`, the same maths as the backend), loan **Top-up** (quote, guarantors' extra blocks, send for approval, approve with `ApprovalDialog` action `loan.top_up`, withdraw), **Part-payment & top-up** loan picker, **Close account** (member search → Deactivate), **Loan ledger** page (`GET /reports/loan-ledger`, CSV through the report run), **Reports at a glance** on the society dashboard, **Open account** page (the open-account dialog). The new **registration form** uploads its documents (`POST /files`) and sends one `POST /members` with the receipt; the account number, branches and introducer come from the API. Member numbers show as "A/c 101001" everywhere; loans show "1.5% a month · reducing balance"; penal interest became the late fee (repayments show "incl. ₹14 late fee"). The Aadhaar OTP check on the registration form stays a frontend mock (no Aadhaar API) |
| FE-43 | Exports, registration documents | CSV exports call the member column **"Member A/c"** (was "Member ID"), to match "A/c 100412" on screen; it is next to the deposit "Account" column, so plain "Account no." would be ambiguous. On the registration form a document the backend refuses (wrong type by its bytes, too large) is marked on its own tile and nothing is registered. Checked in the browser on 27 Dec 2026: 62 checks (new screens 12, registration 4, modules 3–15 regression 46) |
| FE-44 | Full UI audit (27 Dec 2026) | 42 pages × 7 roles, 483 clicks: see `docs/UI-AUDIT-2026-12-27.md`. **Fixed:** menu and pages follow permissions (DEC-22), real names in breadcrumbs, cashier Collect, members ⋯ menu, **Edit staff** screen (`/staff/:id/edit`, saves only changed fields; SKIP-FE-1 done), live username check, reset-password confirmation, fake Aadhaar OTP removed (DEC-21), part-payment filter/label, leftover share-capital wording. **Open:** Upgrades drawer, static Help content, cashier To-do, member login, Import, Send SMS, Deactivate (SKIP-MEM-3), Scheduled reports, limit-rule settings without effect, Keep me signed in |
| FE-11 | Security & login | "Sign-in alerts by SMS" → "by email"; "Confirm top-ups with OTP" saves with `PATCH /settings/limit-rules {requireOtp}`; devices from `/me/sessions` (per-device Sign out now really signs out that device, fixing the mock) |

## Tech decisions taken while building
| Decision | Why |
|---|---|
| NestJS **11** (not 12) | NestJS 12 is ESM-only and `nestjs-zod` doesn't support it yet. 11 is still maintained (11.2.12, Nov 2026). Revisit later |
| TypeScript **5.9** (not 7) | TS 7 (native compiler) changes options NestJS relies on; the Nest 11 CLI ships with 5.9 |
| Vitest + SWC, tests against **real** Postgres/Redis (separate `jsk_crm_test` DB) | Money and date logic must be tested against the real database, not mocks |
| UUID v7 generated in the app | Time-ordered IDs; Postgres 16 has no built-in v7 |
| Audit log made append-only by a DB trigger | Even an app bug can't rewrite history |
| Society rules read from the DB on each request (`SocietyPolicy`, no cache) | A settings change applies on the very next request; it's one primary-key lookup |
| Ledger rules in one pure function (`journalLegs`) used by the PostingService and the demo seed | The demo data and real postings can never disagree about how money is booked |
| Passbook and deposit figures read from the journal lines, not from the transactions table | A transfer touches two accounts; the ledger shows both sides |
| Alert emails sent in the background (not awaited) | A slow or failing mail server must never block a sign-in or a save; moves to the BullMQ worker in module 12 |
| Approval codes are a small registry (`ApprovalsService.register(action, {permission, describe})`) | The module that owns the record decides who may approve it and what the code says; loans, top-ups and day end add their actions without touching the approvals code |
| Loan health, overdue days and penal are computed from the schedule on each read (no stored "overdue"/"NPA" flag, no nightly job yet) | One source of truth; nothing to drift until the module 12 job exists |
| Loan EMIs and disbursals go through `PostingService.postLoan` with explicit ledger legs; modules hook reversals with `posting.onReverse(type, hook)` | The PostingService stays the only way money moves, and the loans module puts its schedule back inside the same reversal transaction |
| Day-end lock as a row lock on `day_books` (share lock in every posting, update lock in the approval) | No posting can slip in between the approval's check and its commit, and postings don't block each other |
| Notifications through a transactional outbox, dispatched with `FOR UPDATE SKIP LOCKED` and one savepoint per event | Two workers never send the same event twice; one bad event never blocks the rest (DEC-06) |
| BullMQ **5.x** (not 6) | The line I know best, still maintained; only `src/infra/queue/queue.ts` touches it (DEC-07) |
| Every screen CSV export audited by one global interceptor (`ExportAuditInterceptor`: GET + `.csv` + Content-Disposition attachment) | PRD §11 "exports are logged" without touching each controller (DEC-12) |
| Uploads through the API, `FileStorage` interface with S3 and local drivers; S3Mock (not MinIO) as the local S3 | Nothing stored before it's checked, no bucket CORS, same code locally and in AWS; MinIO stopped publishing images (DEC-11) |
| Held withdrawals have no journal entry until countersigned | The ledger only ever holds money that moved; "held" is the pending rows, subtracted from what is available |

---

## 5. Definition of done (check before moving to the next module)
1. Tests written **first** for the module's API, rules and edge cases (red → green), including: no data at all,
   permission denied for every role that shouldn't have access, validation errors, India-timezone date boundaries.
2. `npm test` all green, `npm run typecheck` clean, `npm run build` succeeds; `npm run test:coverage` shows
   no untested branches in the module's own files.
3. Real server run: endpoints called with a seeded account (curl or Swagger) and the responses checked.
4. Swagger documents every endpoint and response.
5. Skipped items and assumptions recorded above; seed data updated so the screen shows realistic numbers.
