# Upstream frontend sync, Dec 2026 (DEC-17 "merge first")

**Source:** Orgits/JSKCRM `main` 576c9cd..f349c66 (12 commits, up to 27 Dec 2026). Frontend rules live in that repo's
`CLAUDE.md` ("Society rules") and `src/lib/loan.ts` (+ `loan.test.ts`). The backend copies those rules so screen and
server agree to the rupee. Work items are ticked here as they land; skips and assumptions go to `TRACKER.md` as usual.

## Rules that change

| # | Rule | Frontend source | Backend today |
|---|---|---|---|
| R1 | Members are identified by an **account number**: "10" + the 4-digit member number (member 0412 → `100412`), shown "A/c 100412". Staff IDs and loan numbers unchanged | `lib/format.ts` `accountNoFor`, `validation/patterns.ts` `ACCOUNT_NO` | `member_no` = `JSV-M-0412` |
| R2 | **Interest 1.5 % a month on the reducing balance**, every scheme (18 % a year). Total interest = sum of the schedule | `lib/loan.ts` `ANNUAL_RATE`, `loanQuote` | Scheme rates 9.5–12 %; quote = EMI × months |
| R3 | **Late fee, not penal interest:** no charge up to 15 days late; from the 16th day 0.25 % of the whole EMI, once, rounded to the rupee. Payment order: late fee → interest → principal | `lateFeeFor`, `allocatePayment` | Penal interest per month of delay |
| R4 | **Part-payment:** up to the outstanding, no charge. Member picks *reduce EMI* (same end date) or *reduce tenure* (same EMI). Paid by cash (counts against the work limit, kind `emi`), savings or NEFT | `partPayment`, `PartPaymentView` | Not built |
| R5 | **Top-up:** new principal = outstanding + top-up; new tenure; EMI worked out again; 1 % fee (min ₹250) taken from the top-up; each guarantor blocks 20 % of the top-up more; the **super admin approves with OTP** before the payout to savings. Cap ₹1,00,000 and never past the scheme maximum (whole ₹1,000s) | `topUp`, `topUpLimit`, loan `TopUpView` | Not built (SKIP-LOAN-7) |
| R6 | **No share capital** anywhere (registration, eligibility, member profile, reports) | many | Share accounts, `sharesApplied`, "needs 20 shares" rule |
| R7 | **Registration form v2:** every fee typed (registration fee, monthly deposit, first compulsory deposit, passbook & ID card; 0 allowed), monthly compulsory-deposit amount, PAN optional (Form 60), bank optional but complete once started, current address, home GPS location or Maps link, 1–4 nominees (shares total 100 %, guardian if under 18), introducer (account number), marital status, income band, extra ID, residence type, payment mode, six documents | `validation/member.ts`, `RegisterMemberForm.tsx` | One nominee, shares, PAN and bank required, fees from settings |

## New or changed screens

| Screen | Needs from the backend |
|---|---|
| `/loans/[loanNo]/part-payment` | Quote (preview) and post a part-payment; loan detail lists part-payments |
| `/loans/[loanNo]/top-up` | Top-up limit, quote, request; approve (OTP) / cancel; guarantors' extra blocks |
| `/loans/part-payment` | Running loans to pick from (existing loan list) |
| `/members/close` | Members to pick, then the existing Deactivate screen |
| `/reports/loan-ledger` | Per loan: principal, interest and late fees paid; CSV |
| Dashboard "Reports at a glance" | Today's day book (closing cash, entries), overdue & NPA, interest this financial year (earned on loans vs paid on deposits), FDs maturing in 30 days |
| `/deposits/new` | Existing open-account API (`OpenAccountModal`) |
| Record payment `?member=` lock, foldable sidebar, loan screens' rate label, late-fee lines | Existing APIs + late fee fields |

## Work items

- [x] **W1 Loans rate and late fee (R2, R3):** schemes at 1800 bp; `lateFeeFor`; allocation late fee → interest → principal, late fee charged once per instalment; rename penal → late fee (column, GL head, API fields, P&L line); quote from the schedule sum.
- [x] **W2 Part-payment (R4):** `GET /loans/:no/part-payment/quote`, `POST /loans/:no/part-payments`; replaces the unpaid instalments; ledger Dr cash/savings, Cr loan principal; work limit for cash; receipt.
- [x] **W3 Top-up (R5):** request / approve (step-up OTP, super admin) / cancel; extra liens; payout to savings less the fee; new schedule; notifications to approvers.
- [x] **W4 Loan ledger report** in the report library, with CSV (`GET /reports/loan-ledger?scheme=` for the page).
- [x] **W5 Account numbers (R1):** new format, migration of existing rows, search, files owner parsing, seed.
- [x] **W6 Registration v2 (R7):** new columns and nominee guardian; typed fees stored with the member and used by fee collection; introducer; location.
- [x] **W7 Share capital removed (R6).** (Past share accounts and the SHARE ledger head stay for history.)
- [x] **W8 Dashboard "Reports at a glance"** endpoint (`GET /dashboard/reports-glance`).
- [ ] **W9 Frontend merge** of the 12 commits (32 conflicted files) and wiring of the new screens; lint, typecheck, tests, build; browser run per role.

## Assumptions (⚖ to confirm with the society; copied to TRACKER §4 when built)

- The "monthly deposit" collected at registration opens the member's **savings account** with that amount (PRD Q4 asked whether a savings account opens at registration).
- A part-payment or top-up is only taken when no EMI is overdue (the screens show dues first).
- Existing loans keep the rate they were issued at. The new rate applies to new loans and top-ups. The test deployment starts from fresh demo data at 18 %.
