# Decisions log: what we decided and why

Each decision has the choice, the alternatives considered and the reason.
Earlier decisions are in [`../../docs/backend-plan.md`](../../docs/backend-plan.md) §13 (D1–D19) and in the
"Tech decisions" table of [`TRACKER.md`](TRACKER.md). Business rules guessed while building (to confirm with the
society) are the assumptions (A…) in TRACKER §4.

**How decisions were taken on 23 Dec 2026.** For modules 11–15 the owner said to go with the approaches I
had suggested ("for 11 go with suggestion … just go with the suggested approaches for 11–15") and to keep the
code ready for S3, with the AWS values to be added to `.env` later. Every choice below follows that instruction.
Where a choice depends on a business rule, it is also an assumption (A…) so the society can still change it.

| # | Area | Decision | Status |
|---|---|---|---|
| DEC-01 | Business date (D12, PRD Q18) | Calendar date, with a closed day locked once its day book is approved | Decided 23 Dec 2026 |
| DEC-02 | Day book scope | One day book per date for the whole society | Decided 23 Dec 2026 |
| DEC-03 | Opening cash | The cash ledger's balance at the start of the day | Decided 23 Dec 2026 |
| DEC-04 | Changes after the count | Approval is refused; the cash must be counted again | Decided 23 Dec 2026 |
| DEC-05 | Late counts | A past day that isn't closed can still be counted and approved | Decided 23 Dec 2026 |

---

## DEC-01 · Business date: calendar date + locked closed days (backend plan D12, PRD §14 Q18)

**Question.** Does the society "close the day" before moving to the next date (strict day end), or is the
date simply the calendar date?

**Options.**
1. *Strict day end* (the plan's first proposal): entries belong to an "open business date" that only moves on
   when the super admin approves the day book. If nobody closes Friday, Monday's entries land in Friday (or
   posting is blocked until Friday is closed).
2. *Calendar date only*: the date is today's date in India; the day book is a report with a sign-off that
   doesn't stop anything.
3. *Calendar date + lock* (chosen): the date is today's date in India (Asia/Kolkata), **and** once a date's
   day book is approved nothing more can be posted to it until the super admin reopens it with a reason and a
   code.

**Why option 3.**
- An approved day book can't change afterwards, so "approved" means final, which is what option 1 was for.
- Nothing gets stuck. A forgotten close, a holiday or a sick cashier never blocks the next day's counter,
  and nobody has to decide which days are business days.
- Every module built so far already dates entries by the India calendar date, so nothing else had to change.
- The society can move to option 1 later without changing the data: `day_books` already records each date's
  status.

**What follows from it.**
- Postings (counter, fees, EMIs, loan payouts, countersigns and reversals) check the lock first: `DAY_CLOSED`.
- Only **today's** day can be reopened, because entries can only be posted to today.
- Reversing an entry from a closed day is still possible: the reversal is a new entry dated today. The closed
  day's book keeps its totals, and the original entry shows "reversed on …".
- SKIP-DASH-4 and SKIP-DEP-6 are closed: "today" is the India calendar date by decision. Daily limits reset at
  midnight. The other reset times and carry-forward (SKIP-LIM-2) are a limits feature, not a business-date
  question.

**How it's built.** `DayLock.assertOpen` runs first in every posting transaction and takes a *share* lock on
that date's `day_books` row. Approval takes an *update* lock, so it waits for postings already running. Any
posting that starts after the approval sees the closed day.

## DEC-02 · One day book per date for the whole society

**Why.** The day book screen has one sign-off ("All branches · all staff · day closed at 7:02 PM by …") and
one cash count. Branch and staff are filters on that one book.

**Trade-off.** If each branch keeps its own cash drawer and counts it separately, this needs per-branch counts
(SKIP-DAY-1). That ties in with D16 (branch scoping), which is still open.

## DEC-03 · Opening cash = the cash ledger's balance at the start of the day

**Options.** The previous day's *counted* cash, or the ledger's cash balance.

**Why the ledger.** A count that doesn't match is recorded with a note but not yet booked as a "cash short /
excess" voucher (SKIP-DAY-3). Carrying the counted figure forward would make the ledger and the day book
disagree from then on. When the count matched, the two figures are the same, which is the normal case.

## DEC-04 · Entries posted after the count: approval is refused

**Why.** The count is a snapshot of the expected cash. If entries arrive between the count and the approval,
the approved closing figure would be wrong. Approval checks the snapshot and refuses with `DAY_CHANGED`; the
cashier counts again, and the approval code is bound to the counted amount.

**Rejected alternative:** locking the day at the count. That would stop the counter while the super admin is
away, and the approval is the real close.

## DEC-05 · Counting and approving a past day that isn't closed

**Why.** A count may be done at 7 PM and only entered the next morning, or the super admin may approve late.
Past days take no new entries anyway, so their expected cash can't move. Days that are never counted stay
"not closed". The screen shows that, and it blocks nothing.
