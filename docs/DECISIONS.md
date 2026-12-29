# Decisions log: what we decided and why

Each decision has the choice, the alternatives considered and the reason.
Earlier decisions are in the backend plan §13 (D1–D19, kept outside this repository) and in the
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
| DEC-06 | How notifications are sent | Transactional outbox → worker → in-app rows + email rows with retries | Decided 23 Dec 2026 |
| DEC-07 | Where the worker runs | One BullMQ queue; inside the API in dev, its own container in production | Decided 23 Dec 2026 |
| DEC-08 | Daily job timing | "Once a day, after its time" with catch-up (`job_runs`), checked every minute | Decided 23 Dec 2026 |
| DEC-09 | Channels for staff and members | Staff: in-app + email (per preferences). Members/guarantors: printed letters; SMS only after DLT | Decided 23 Dec 2026 |
| DEC-10 | Guarantor 30-day alert | Automatic printed-letter notices from the daily scan (Society switch, on by default) | Decided 23 Dec 2026 |
| DEC-11 | File storage and uploads | Through the API into S3 (S3Mock locally); one private bucket; pending uploads attached when the form is saved | Decided 23 Dec 2026 |
| DEC-13 | Help desk (PRD Q "inside the product or a vendor desk?") | Inside the product; the super admin answers tickets | Decided 23 Dec 2026 |
| DEC-14 | Global search | Plain SQL over members, loans, transactions and accounts; only the groups you may see | Decided 23 Dec 2026 |
| DEC-15 | Audit Log screen | Super admin only; the server turns each action code into words | Decided 23 Dec 2026 |
| DEC-12 | Reports and exports | CSV generated on request, kept as a file in S3 `exports/` with a run record; every export audited (one interceptor for all screens) | Decided 23 Dec 2026 |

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

## DEC-06 · Notifications: transactional outbox → worker → delivery rows

**What.** A module that changes something also writes an `outbox_events` row **in the same database
transaction** (`Notify.emit(tx, …)`). The worker reads new events (`FOR UPDATE SKIP LOCKED`), works out
who should get each one and through which channels, and writes one `notifications` row per person and
channel: `in_app` (delivered) or `email` (queued, then sent / failed).

**Alternatives.** Sending email straight from the request handler, as module 5's sign-in alerts still do.
Or putting jobs on the queue right after the commit.

**Why.**
- A change that rolls back never notifies anyone, and a change that commits always does. With
  "send after commit", a crash between the commit and the send loses the message.
- A slow or broken mail server (Brevo down, SMTP timeouts) never slows the counter, an approval or a
  posting.
- Every email has a row with its status, attempts and last error. Failed emails are retried with
  backoff (5 attempts), and a sweep re-queues any whose queue job was lost.
- The bell is just a query on `notifications`, so read state lives per person on the server.

## DEC-07 · One BullMQ queue; the worker runs inside the API in dev, separately in production

**What.** One queue (`jobs`, Redis prefix `QUEUE_PREFIX`), with job schedulers:
- outbox dispatch every 3 s;
- email sweep every 2 min;
- daily-jobs tick every 60 s.

`WORKER_ENABLED=true` makes a process run the worker. Production runs the API with `false` and a second
container with `node dist/worker.js` (the same code, without HTTP).

**Why.**
- BullMQ was already decided (D14).
- One queue is plenty for one society, a few hundred messages a day.
- Running the worker in-process in dev saves memory on this machine.
- A separate container in production means a long job never delays a page.
- BullMQ **5.x** is used (5.81): it is the line I know best and it is still maintained. 6.x came out recently;
  moving up later should not change our code (one file: `src/infra/queue/queue.ts`).

## DEC-08 · Daily jobs: "once a day, after its time", with catch-up

**What.** Every minute the worker checks the daily jobs:
- overdue scan, after 11:00;
- branch cash summary, after the Society settings time (18:00), when switched on;
- daily summary, after 19:00.

Each job runs once per date (a `job_runs` row, written in the same transaction as the job's events).

**Why.** There is one server, and deploys or restarts happen in the evening. With exact cron times, a
restart at 6:59 PM would skip that day's summary. With "after its time, once", the job runs as soon as the
worker is back. The rows also record when each job ran and what it did.

## DEC-09 · Who is told, and how

**Staff** get **in-app + email**, as each person chooses in Settings → Notification preferences (no choice
saved = the default). SMS to staff stays off: staff codes go by email (D7).

**Members and guarantors** get no automatic messages yet, because SMS needs the society's DLT registration
(backend plan §2, Appendix A.5). Guarantors get the **printed letter** (DEC-10).

Who receives each event (the audience) is in `notification-rules.ts` and in assumptions A71–A75 (to confirm
with the society). Nobody is told about their own action. For example, the cashier who entered a large
withdrawal isn't asked to countersign it.

## DEC-10 · Guarantor alert at 30 days overdue: automatic letter notices

**What.** The daily scan takes running loans that are at least *Society settings → "Alert guarantors at N
days overdue"* days behind (30 by default). If the switch is on (the default), it records a **letter**
notice for each guarantor not yet told since the loan fell behind: the same record as the Guarantors
screen's "Notify all". It then tells staff "N more loans are now 30+ days overdue". Each loan is announced
once each time it falls behind (`loan_overdue_alerts`).

**Why.** The setting exists in Society settings and the PRD lists the job (§6.10). The letter is the only
channel available without DLT. The office prints the letters from the Guarantors screen, as it does today.
SMS to guarantors is added once DLT exists (SKIP-LOAN-2).

## DEC-11 · Files: upload through the API, stored in S3 (S3Mock locally), attached when the form is saved

The owner asked for this to be ready for S3 now, with the AWS values added to `.env` later. What to create
in AWS and where each value goes: [`AWS-SETUP.md`](AWS-SETUP.md).

**What.**
- `POST /files` (multipart) checks the purpose, the size and the file's **first bytes** (a real PDF / JPG /
  PNG, whatever the name or the browser says), then stores it through `FileStorage` and records a
  `files` row.
- Files are viewed through `GET /files/:id/content`, after a permission check. Every view of an Aadhaar or
  PAN copy is audited.
- Two storage drivers behind one interface:
  - `s3`: AWS SDK v3. It works with Amazon S3 and with any S3-compatible server.
  - `local`: a folder, for running without Docker. Refused in production.
- Locally, `docker compose` runs **S3Mock** on port 9090, so development uses the same S3 code path as
  production.

**Options considered.**
1. *Presigned POST straight to S3* (the plan's first idea, §7): the browser uploads to S3 and the API checks
   the file afterwards.
2. *Through the API* (chosen).

**Why through the API.**
- Nothing is stored before it is checked. With presigned uploads a bad file sits in the bucket until the
  "complete" call, and needs a clean-up.
- No CORS rules on the bucket and no browser ever talks to S3. The bucket stays fully private (Block
  Public Access on) and is only reachable by the app's IAM role or key.
- The same flow works with the local driver, so tests and Docker-less development need no S3.
- The files are small (2–5 MB, staff only) and few (hundreds a month), so carrying the bytes through the
  EC2 instance costs nothing noticeable.
- One place checks permissions and writes the audit log.

**Why S3Mock, not MinIO.** MinIO stopped publishing its community images (Docker Hub and quay.io both
refuse the pull as of Dec 2026). Adobe S3Mock is maintained, small (about 180 MB RAM), and implements the
calls we use: Put, Get, Delete, HeadBucket.

**Forms before the record exists** (Register member, New loan, Add staff). Files uploaded there are
`pending`. The form sends their ids in `documents`, and the record is created and the files are attached
in **one transaction**. Only the person who uploaded a file can attach it. An hourly job deletes pending
uploads older than 24 h, so abandoned forms leave nothing behind.

**History.** A new upload for a single-file purpose (photo, Aadhaar, agreement…) marks the old one
`replaced`; it is not deleted. Removing a file marks it `deleted` and keeps the bytes. Only a pending file
that was never attached is deleted for good. The bucket's versioning (AWS-SETUP.md) is a second safety net.

**Storage keys** are `kyc/`, `loans/`, `staff/` or `exports/`, then `YYYY/MM/<file id>.<ext>`. They never
contain a name or an ID number, so the bucket listing reveals nothing (backend plan §7).

## DEC-12 · Reports: CSV on request, kept in S3, every export audited

**What.**
- `POST /reports/:code/runs` builds the report's CSV and stores it as a file (`exports/…`). It records a
  `report_runs` row, which gives "Last run" and the export history, and writes `report.exported` to the
  audit log.
- Downloading the file (`GET /files/:id/content`) writes `report.downloaded`.
- Every CSV a screen exports (members, loans, transactions, staff, repayments, day book, deposits…) writes
  `export.downloaded` with the filters used. This is done by one interceptor, so no controller can forget.
- Money reports (trial balance, profit & loss, balance sheet, receipts & payments) come from the
  **ledger** (journal lines). Registers come from their tables.

**Why.**
- Generate on request: the data is small (one society), so a report takes well under a second and nothing
  needs a queue. The worker is there if scheduled reports are added later.
- Keep the file in S3 (the owner noted reports and exports are related to S3): the export history can hand
  out the **same figures** again, even after more entries are posted. S3 is cheap. A lifecycle rule can
  expire old exports after 90 days (AWS-SETUP.md).
- Audit every export: PRD §5.26 ("Every export is recorded in the Audit Log") and §11.
- CSV, not PDF: CSV opens in Excel, which the office already uses. PDFs need agreed layouts (SKIP-FILES-1).
  The day book and the other screens print from the browser.

**Limits to know.**
- Profit & loss only shows what the system posts: loan interest, penal interest, fees, and deposit interest
  once interest posting exists (SKIP-DEP-3).
- Salaries, rent and other office expenses aren't entered anywhere yet (SKIP-REP-3).
- The balance sheet shows the year's result as a "Surplus" line. Year-end closing entries and transfers to
  the reserve fund are not done (SKIP-REP-4).

## DEC-13 · Help desk inside the product, answered by the super admin

**Question (PRD §5.34, §14).** Are tickets handled inside the product (by the super admin) or by an
external vendor support desk?

**Choice.** Inside the product.
- Any staff member raises a ticket: category, subject, the transaction or member it is about, details.
- The super admin is told (bell + email per their preferences). They see every ticket, reply, and set it to
  In progress, Planned or Resolved; the person who raised it is told each time.
- A reply from the raiser reopens a resolved ticket.
- Everything is audited.

**Why.**
- There is no vendor desk today.
- Most ticket categories are things only the super admin can do anyway: reversals, member corrections,
  access.
- Notifications and the audit log already exist, so nothing new is needed.
- Moving to an external desk later is a matter of forwarding `ticket.raised` events.

**Privacy.** The dialog says "Don't include Aadhaar numbers". The API **refuses** a ticket or reply that
contains a 12-digit Aadhaar-like number, because tickets aren't encrypted like the KYC fields.

## DEC-14 · Global search with plain SQL, scoped to what you may see

**What.** The top bar's quick results (5 per group) and the `/search` page search members (name, member
ID, mobile), loans (loan no., borrower), transactions (TXN, receipt no., UPI/cheque reference, member,
account) and deposit accounts. Each group is shown only to people with permission to view it: data entry
sees members and accounts, not loans or money.

**Why.** At one society's size (thousands of members, about 100k transactions), `ILIKE` on indexed
columns answers in milliseconds (backend plan §1.2: plain Postgres is enough). A search engine would be
one more server to run. If it ever gets slow, a `pg_trgm` index is the next step (SKIP-SEARCH-1).

## DEC-15 · Audit Log: super admin only, actions in words

**What.** `GET /audit` and `/audit/export.csv` need `audit.view`, which is the super admin by default (PRD
§2.2: the Audit Log is super-admin-only in the UI). The server turns each action code into the screen's
words ("Approved day book · closing cash ₹3,08,150"). An unknown code still shows, as readable words, so
nothing can be hidden. The export is itself audited.

**Why server-side wording.** The CSV export, the screen and any future report then say exactly the same
thing. New modules add their wording in one place (`audit-text.ts`), with a test that every worded action
reads cleanly.

## DEC-16 · Where the code lives: public backend, frontend on a private fork branch (25 Dec 2026)

**What.** On the owner's instruction:
- **Backend:** a new **public** repository, [jatin-vashisht/jsk-be](https://github.com/jatin-vashisht/jsk-be),
  with the full history on `main`. The README walks a new developer from `git clone` to a signed-in API.
- **Frontend:** the upstream repository (Orgits/JSKCRM) is private. It was forked to
  [jatin-vashisht/JSKCRM](https://github.com/jatin-vashisht/JSKCRM), and the backend connection is one commit
  on the branch **`backend-integration`**. Upstream had no new commits or branches since 2 Dec, so there
  was nothing to merge and no new screens to connect.
- **Kept out of both:** the PRD, the backend plan and the design screenshots (the parent `jsk-crm/docs` folder).

**Why.**
- *Public backend:* the owner asked for it. Before it went public, the whole history was scanned for
  secrets: none. The only key in it is the development `FIELD_ENCRYPTION_KEY` in `.env.example`, which is
  public by design, and the app refuses to start in production with it.
- *Branch, not the fork's `main`:* the fork's `main` stays identical to upstream, so a pull request to
  Orgits from `backend-integration` shows exactly our change. A fork of a private repository stays
  private on GitHub, so the frontend is not public.
- *PRD and plan kept out:* they are the society's product document and our planning notes, and the
  frontend they describe is private. Publishing them is the owner's call. The documents here name them by
  section ("backend plan §13") instead of linking to files that aren't in the repository.

**Not decided here.** A licence. Without one, the public code may be read but not reused. That is for the
owner or the society to choose.

## DEC-17 · Test deployment: EC2 for the API, Neon for the database, Brevo for email, Vercel for the frontend (27 Dec 2026)

**What.** The owner's plan for the first live deployment, which the owner will test end to end:
- **Backend:** the API and the background worker on a **new EC2** that the owner provides. Not the shared
  existing shared server, which has 1 GB of memory and already runs another live site.
- **Database:** **Neon** (managed Postgres 16), not RDS and not a database on the EC2. Neon has no Mumbai
  region, so the project goes in **AWS Singapore** (the nearest one). The EC2 is in Mumbai (DEC-19).
- **Email and sign-in codes:** **Brevo**, through Brevo's web API with an API key (the owner's existing account and its
  verified sender that the owner's other project already uses). Not SES. Every sign-in and
  approval code goes by email. Member SMS waits (DLT registration needed).
- **Frontend:** **Vercel**. The browser only talks to the Vercel address; Next.js forwards `/api/v1/*` to the
  API, so the session cookie stays first-party and no CORS set-up is needed.
- **API address:** a free `sslip.io` host name with a Let's Encrypt certificate until the society has a
  domain. The Vercel-to-API traffic carries passwords and session cookies, so it must be HTTPS.
- **Data:** this test deployment starts with the **demo data** (members, accounts, loans, test staff),
  with sign-in codes going to the owner's email. A real go-live starts from a clean database.
- **Order:** the 12 new upstream frontend commits (account numbers, 1.5 % a month loans with a late fee,
  part-payment and top-up, no share capital, the new registration form, the foldable menu) are merged,
  and the backend is changed to match, **before** deploying.

**Why.**
- *Owner's call on Neon over RDS* (the earlier recommendation, `GO-LIVE.md` §1): no AWS console work for
  the database, and a free plan for testing. The trade-offs, accepted: database calls cross to Singapore
  unless the EC2 is there too, and the stored Aadhaar/PAN/bank numbers sit outside India.
- *Brevo over SES:* the account, the verified sender and the API key already exist and work for the
  owner's other product; SES would need its own domain verification and a sandbox exit.
- *New EC2:* the shared server has about 100 MB of free memory, too little for this API, its worker and Redis
  next to the site it already runs.
- *Merge first:* testing a frontend whose loan and member rules the society has already replaced would
  waste the owner's testing time.

**What the code needs for it** (tracked in `TRACKER.md`): a Brevo API mail driver; SSL and resilient
connections for Neon (SKIP-INFRA-5); a production first-run command (with an opt-in demo-data mode for this
test); request rate limits on sign-in; production process set-up on the EC2.

## DEC-18 · Following the society's new rules from the upstream frontend (27 Dec 2026)

**What.** The 12 upstream frontend commits (Orgits/JSKCRM, to f349c66) changed society rules. The backend now
follows them exactly, so the screens and the ledger agree to the rupee (spec: `docs/specs/upstream-sync-2026-12.md`):
- **Account numbers** replace member IDs: "10" + the 4-digit member number (`JSV-M-0412` → `100412`, migration 0017).
- **1.5 % a month on the reducing balance** for every scheme; quotes add up the schedule.
- **A one-off late fee** (0.25 % of the EMI after 15 days) replaces penal interest; payments clear it first.
- **Part-payment** (lower EMI or shorter loan) and **top-up** (super admin approves with a code), recorded in
  `loan_changes`; the unpaid EMIs are worked out again with the same maths as `lib/loan.ts`.
- **No share capital**: no share accounts, no shares bought from loans, no share capital register. Old share accounts
  and ledger lines stay as history.
- **One registration form with the receipt**: every amount typed by staff (0 allowed); the monthly deposit opens the
  savings account, the first compulsory deposit the CD account; up to 4 nominees, introducer, current address, home
  location, optional PAN (Form 60) and bank.
- New reads for new screens: the loan ledger page and the dashboard's "Reports at a glance".

**Why.**
- *Merge first, then deploy* was the owner's choice (DEC-17): the owner's testing should cover the rules the society
  actually uses.
- *Copy the frontend's maths, not approximate it:* the screens preview part-payments and top-ups themselves; any
  difference of a rupee between preview and receipt would look like an error. The backend tests use the frontend's own
  figures (LN-2025-0612: ₹5,423 EMI, ₹4,205 after a ₹20,000 part-payment, ₹5,028 after a ₹50,000 top-up).
- *Keep history instead of rewriting it:* the ledger is append-only, so past penal income keeps its own head and past
  share capital stays where it is.

**Assumptions to confirm** are A86–A93 in `TRACKER.md` (e.g. the monthly deposit opening savings, no part-payment while
an EMI is due, top-up payout only to savings).

## DEC-19 · The EC2 goes in Mumbai, on a t3.micro if memory allows (27 Dec 2026)

**What.** The API server is an EC2 in **Mumbai (ap-south-1)**, Ubuntu 24.04, 20 GB gp3 disk, an Elastic IP,
ports 22 (owner's IP only), 80 and 443. Neon stays in **AWS Singapore**, its nearest region. The owner may
pick **t3.micro** (1 GB) instead of t3.small (2 GB); on a t3.micro the API and the background jobs run as one
Node process with a memory cap, and the 2 GB swap file stays.

**Why.**
- *Mumbai:* the owner's call; the extra time for each database call to Singapore (Mumbai ↔ Singapore) is
  accepted for this test. The data in Neon is still outside India, as already accepted in DEC-17.
- *t3.micro can work:* measured on 27 Dec with the production build and the demo data (about 1,000 requests
  from 5 staff, reports and CSV exports): one process with the jobs inside used about 185 MB and peaked at
  247 MB; as two processes, 223 MB + 111–164 MB. Redis used 9 MB. With the operating system (about
  200–300 MB, estimated) a single process leaves about 400 MB of the 1 GB free. A t3.nano (0.5 GB) does not
  fit without living on swap.
- *Elastic IP:* the free `sslip.io` API host name is made from the server's IP, so the IP must not change.
- *Neon project:* `jsk-crm` (curly-surf-58108122), Postgres 16, AWS Singapore, created 27 Dec 2026 on the owner's
  free plan. The server uses the direct address with `sslmode=verify-full`; first connection from Mumbai about 0.6 s,
  the 21 migrations about 23 s. Brevo stays the ICB sender for now (owner, 27 Dec); a JSK sender comes later.

## DEC-20 · The test deployment is live; email through the owner's Brevo account (27 Dec 2026)

**What.**
- Frontend: Vercel project `jsk-crm` → **https://jsk-crm.vercel.app**, deployed with the CLI from `jsk-fe`
  (`backend-integration`), `API_URL=https://15-252-53-196.sslip.io`, server functions in Mumbai (`bom1`).
- Backend: EC2 t3.micro in Mumbai, one PM2 process (API and jobs), Redis on the box, uploads on the box's disk.
- Email: the **owner's Brevo account** (free plan, 300 a day), not the other project's. Sender
  `Jai Shri Vishnu Society <owner's Gmail>`; Brevo rewrites a free-mail sender to an address on its own signed domain
  (`…@<account>.brevosend.com`, reply-to the Gmail), so the mail is authenticated and reaches the inbox.
- Data: demo data and 12 demo staff; their codes go to plus-addresses of the owner's Gmail.

**Why.**
- *Owner's Brevo account:* the owner gave its API key and confirmed the test email arrived. The other project's key
  was blocked by that account's "Authorised IPs" list, and JSK mail should not carry another project's name.
- *Brevo's rewrite is acceptable for testing:* a Gmail address cannot be authenticated for Brevo's servers (Gmail's
  DMARC), so without the rewrite sign-in codes would land in spam. **Before real use** the society needs its own
  domain, authenticated in Brevo (SPF, DKIM, DMARC), and a sender on it.
- *Job emails:* the 7 PM daily summary and overdue alerts go to every demo staff member, about 12–20 emails a day,
  well inside the free plan. Demo members have no email addresses, so nothing is sent to made-up inboxes.


## DEC-21 · Aadhaar is checked in person; no fake OTP step (27 Dec 2026)

**What.** The registration form no longer has "Verify Aadhaar with OTP". Staff check the member's original Aadhaar
card, upload a copy and tick "I have verified the applicant's original KYC documents in person". Every new member is
saved with KYC **Pending** until "KYC originals checked" is recorded on the profile (unchanged backend behaviour).

**Why.** The step came from the frontend design and was never real: no OTP was sent, the code was always 123456,
yet the form then said "Aadhaar verified". A genuine Aadhaar OTP comes from UIDAI to the mobile linked to the
Aadhaar and can only be requested through a licensed provider (DigiLocker-based Aadhaar via Digio, Setu, Surepass…,
roughly ₹3–10 a check, with a contract). The owner chose the honest in-person check for now (27 Dec); a real
DigiLocker check can be added later with a provider's API key.

## DEC-22 · Menu and pages follow the role's permissions (27 Dec 2026)

**What.** `jsk-fe/src/lib/access.ts` lists which permission each staff page needs, mirroring the backend's
`@RequirePermissions` on the API that page loads. The side menu hides what a role can't use, and opening such a page
directly shows "You don't have access to this page". The member profile hides Passbook, Record payment, New loan
and Deactivate the same way.

**Why.** The full UI audit (`UI-AUDIT-2026-12-27.md`) found that every role except the super admin saw the whole
menu and then got empty tables or an endless "Loading…" (data entry on Loans, loan officer on Deposits). The backend
already refused the data; the screens just didn't say so. One list for menu and page keeps the two from drifting.

## DEC-23 · Codes by SMS through AWS End User Messaging, email always as well (27 Dec 2026)

**What.** Sign-in and approval codes go to the staff member's mobile (AWS End User Messaging SMS,
`SendTextMessage`, Mumbai) **and** to their email at the same time. Email is the fallback: a failed SMS is logged
and the email still carries the code; the request fails only if nothing was delivered. The screen names exactly
where the code went ("+91 98XXX XX672 and k•••@gmail.com"). `SMS_ONLY_TO` limits SMS to listed mobiles on test
deployments (empty = everyone, "none" = nobody), because demo staff and members have made-up numbers that may
belong to real people. Without DLT the international route is used (random sender, higher price); after the DLT
registration, `SMS_SENDER_ID`, `SMS_DLT_ENTITY_ID` and `SMS_DLT_TEMPLATE_OTP` switch to the local route.

**Why.**
- *Owner's request* (27 Dec): codes on both mobile and email, email as the fallback; End User Messaging rather than
  SNS (SNS sends SMS through the same service, but registrations, sender IDs and spend limits live here).
- *Credentials:* the API server is in a different AWS account from the one that sends SMS, so it can't use an
  instance role. It uses an IAM user, `jsk-crm-sms`, whose only permission is `sms-voice:SendTextMessage` in
  ap-south-1. The key is only in the server's `.env` and the owner's `jsk-crm/secrets/aws-sms.env`.
- *Fixed wording* (`otpSmsText`): Indian carriers reject local-route messages that don't match the registered DLT
  template, so the text must never vary.

**Owner actions** (`OWNER-ACTIONS.md`): verify your mobile in the SMS sandbox, put it in `SMS_ONLY_TO`, request
production access and a higher spend limit (the sandbox allows only verified numbers and $1 a month), and later the
DLT registration (PAN, TAN, GSTIN, CIN, letter of authorisation) for the cheaper local route.

## DEC-24 · Deactivating a member pays the final settlement and closes everything (28 Dec 2026)

**What.** `GET /members/:no/closure` shows the checks (no running loan, not a guarantor, no lien, no dues), every
open account with its balance and closing interest, the total, and whether cash is allowed. `POST
/members/:no/deactivate` (super admin code, action `member.deactivate`, for exactly that total) credits the closing
interest, pays out every account on one PAY voucher (bank transfer with its UTR, or cash up to the s.269T cap of
₹20,000), closes the accounts and the membership (reason, request date, notes, payout mode and reference are kept),
attaches the signed closure request and writes the audit entry. All money goes through `PostingService` (new entry
types `interest` and `closure_payout`; a cash payout counts as a withdrawal on the daily limit).

**Why.** The audit (DEC-22) found the screen's final button did nothing and its numbers came from the old demo store
(cash cap, a made-up closure charge, a fake code box). Closing interest is new money maths, so the rules are pure
functions with tests (`closure-rules.ts`) and the assumptions below are flagged for the society.

**Assumptions to confirm** (TRACKER A94–A97): daily-balance interest at the account's rate up to the closing day;
fixed deposits closed early earn their rate minus 1%; no closure charges; one payout mode for all accounts.

## DEC-25 · Members CSV import: all or nothing, without balances (28 Dec 2026)

**What.** Members → Import: download a template (`GET /members/import/template.csv`), fill it in, choose the file.
The browser reads it (`lib/csv-parse.ts`) and sends the rows; `POST /members/import` checks every row (name, mobile
and joining date required; Aadhaar, PAN, PIN, dates, membership type; the same Aadhaar, PAN or account number twice in
the file; Aadhaar/PAN already registered; account number taken; unknown branch) and lists the problems by row. With
`commit` it imports only when nothing needs fixing, in one transaction: members are **active with KYC pending**,
numbered after the last account number (or keep the number from the file), with the nominee, and their
compulsory-deposit account (and savings when `open_savings` is yes) opened at ₹0. Up to 500 rows per file; needs
`members.create`. Header spellings such as "Name", "Phone", "Admission date" or "A/c No" are understood.

**Why.** The Members list's Import button said "not available". The society will bring its paper register in, so
checking before saving (and saving all or nothing) avoids half-imported files and duplicates.

**Not included: opening balances.** Bringing in existing deposit and loan balances needs an accounting decision (which
ledger head balances the opening entries, and the cut-over date) — SKIP-MEM-11.

## DEC-26 · Scheduled reports: run as the owner, tell people with a link (28 Dec 2026)

**What.** Reports → Scheduled reports (`/reports/schedules`): a library report runs every day, every week (chosen
weekday) or every month (day 1–28) at an India time. Each minute the worker runs what is due **as the person who
scheduled it** (the report shows only what that person may see), stores the file in the export history and tells
the chosen recipients — staff who can see reports — in the app and by email (new preference "Scheduled report
ready"), with a link to Reports. A failed run keeps its reason on the schedule and is tried again at the next run.
Reports that need a member or loan can't be scheduled; date-based ones use the day they run, ranges the financial
year to date. The owner or the super admin can pause, resume or delete a schedule.

**Why.** The library's "Scheduled reports" button was the last "not available" in the app. *A link, not an
attachment:* report files hold member data; a link needs a sign-in, an emailed file does not.

## DEC-27 · Member portal: account number + mobile + code, read-only (28 Dec 2026)

**What.** `/member-login` → `POST /auth/member/login` (account number and the mobile on record; an active
membership) sends a code by SMS (when allowed) and email (when the member has one); `POST /auth/member/otp/verify`
opens a **member session in its own cookie** (`jsk_msid`). Members see their profile, deposit accounts and
balances, each passbook, and their loans with the EMI schedule (`/member/me`, `/member/accounts`,
`/member/accounts/:no/passbook`, `/member/loans`, `/member/loans/:no`). Nothing in the portal changes money or
details; everything is checked to belong to the signed-in member. Staff and member sessions never open each other's
pages. Sign-in attempts share the per-IP limit with staff sign-in; a deactivated member can't sign in and an open
session ends.

**Why.** PRD Q10 (portal scope) was open; the owner asked for member sign-in and for everything to work. Read-only is
the safe first scope: members can check balances and EMIs without a visit; any change still happens at the counter.

**Note for the test deployment.** A member needs an email on their record, or SMS switched on for their mobile
(`SMS_ONLY_TO`, OWNER-ACTIONS §A2), to receive a code; demo members have neither, so add an email to one (Members →
Edit) to try the portal. If neither channel exists the login says so ("ask the society office").


## DEC-28 · The introducer is optional on registration (28 Dec 2026)

**What.** "Introduced by (existing member)" may be left blank on the registration form and in `POST /members`
(left out or `""` = none). When one is given it must still be an active member. The introducer's declaration upload
was already optional.

**Why.** Owner's instruction: not every applicant comes through an existing member. The bye-law check (introducer a
member for 3+ years) is still shown as a hint when an introducer is picked.

## DEC-29 · Live uploads and report files go to S3 (28 Dec 2026)

**What.** Bucket `jsk-crm-prod-files` in Mumbai (ap-south-1), set up as [`AWS-SETUP.md`](AWS-SETUP.md) §1.1 plans:
all public access blocked, ACLs off, versioning on, SSE-S3 encryption, HTTPS-only bucket policy. Clean-up rules:
`exports/` (report CSVs) expire after 90 days (old versions after 7), `health/` (storage-check probes) after 1 day,
unfinished uploads after 7 days. `kyc/`, `loans/` and `staff/` are never expired. The server reaches it as IAM user
`jsk-crm-files` (put/get/delete on the bucket's objects, list on the bucket, nothing else); its key is only in the
server's `.env` and the owner's local `secrets/aws-s3.env`.

**Why.** Owner's instruction. The server's disk had no backup; S3 keeps versions, survives the server, and costs a
few rupees a month at this size. An **IAM user key rather than an EC2 role** because the EC2 runs in a different AWS
account from the bucket (AWS-SETUP §1.2 option B). Nothing had been uploaded yet, so there were no files to move.

## DEC-30 · The live database was reset to a clean start (28 Dec 2026)

**What.** On the owner's instruction every member, account, loan, transaction, journal entry, day book, notification,
ticket, report run, file record and audit entry was removed, along with the 11 demo staff. Kept: the two super
admins (`krishna.v`, `jatin.v`) with their passwords, and all configuration (branches, roles and permissions,
deposit and loan schemes, limit rules, ledger heads, society settings). Member, receipt and voucher numbers start
again from the beginning. A full copy from just before is kept as Neon branch `backup-before-cleanup-2026-12-28`.

**Why.** The demo data had served its purpose; the CRM is being shared with other testers, who should start from
an empty register.


## DEC-31 · API replies are never cacheable: `Cache-Control: no-store`, no ETags (29 Dec 2026)

**What.** Every API reply carries `Cache-Control: no-store`, and Express ETags are off.

**Why.** The API sent no cache header, so Vercel's edge (which forwards `/api/v1/*` to the EC2) filled in
`public, max-age=0, must-revalidate`: one person's member list, balances or KYC data marked as shareable, with
ETags and `Vary: Origin` only (not the session cookie). While testing the live registration form, some repeated
identical searches never reached the server and the member picker stayed on "Searching…". `no-store` is the
correct header for private data in any case and tells every proxy not to cache, hold or share the reply.
