# What's needed from you (the owner)

Status on **23 Dec 2026**: backend modules 0–15 are built, tested (535 tests) and committed in `jsk-be`. Their
screens are connected in `jsk-fe`, as **uncommitted** changes as you asked.

This page lists what only you (or the society) can do or decide. Each item links to where the details live.

> **Deploying?** [`GO-LIVE.md`](GO-LIVE.md) (27 Dec) has the go-live checklist for AWS, with the database and
> messaging recommendations still waiting for your answer.

---

## A. Accounts and keys to get (then put them in `jsk-be/.env` on the server)

| # | What | Where it's explained | Unblocks |
|---|---|---|---|
| A1 | **AWS**: one S3 bucket in Mumbai (`ap-south-1`), private, versioning on. Permission through an IAM role on the EC2 (or an access key until the EC2 exists). Put `STORAGE_DRIVER=s3`, `S3_BUCKET`, `S3_REGION` (and the key pair only for an access key) in `.env`, then run `npm run storage:check` | [`AWS-SETUP.md`](AWS-SETUP.md) §1–2 | Uploads and report files in production (the code is ready; locally it uses S3Mock) |
| A2 | **Brevo** (free plan): verify your domain (SPF / DKIM / DMARC); SMTP login → `SMTP_HOST=smtp-relay.brevo.com`, `SMTP_PORT=587`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`; then `OTP_PROVIDER=email` | [`AWS-SETUP.md`](AWS-SETUP.md) §3, backend plan §2 | Real sign-in codes and notification emails (now Mailpit / mock code 123456) |
| A3 | **Domain** for the app, e.g. `crm.<your-domain>` → `APP_URL`, `CORS_ORIGINS` | [`AWS-SETUP.md`](AWS-SETUP.md) §3 | Links in emails, HTTPS |
| A4 | **EC2** (Mumbai) for the production Docker Compose | backend plan §3.5 | The production compose file, Caddy (HTTPS) and backups. That build is still to do on my side: TRACKER SKIP-INFRA-3 |
| A5 | Generate the production **`FIELD_ENCRYPTION_KEY`** (`openssl rand -base64 32`) and **back it up** somewhere safe (password manager) | `.env.example` | Encryption of Aadhaar / PAN / bank numbers. Losing it makes them unreadable |
| A6 | Later, only if members should get SMS: the society's **DLT registration** (sender header, templates) and an SMS provider | backend plan §2, TRACKER SKIP-NOTIF-1 | Receipts / EMI reminders / guarantor SMS (now: staff in-app + email, guarantors get printed letters) |

## A2. SMS codes (AWS End User Messaging, DEC-23) — to switch them on

Built and deployed on 28 Dec 2026: every sign-in and approval code goes by SMS **and** email; email is the fallback.
The server already has a send-only key (IAM user `jsk-crm-sms` in account 175921209847, Mumbai). Tested from the
server: AWS accepted the key and refused delivery only because of the account's SMS sandbox and $1 spend limit.

1. **Verify your mobile in the sandbox** (2 minutes): AWS console → End User Messaging SMS (Mumbai) → *Destination
   phone numbers* → *Add destination phone number* → your mobile → enter the code AWS texts you.
2. **Allow it on the server**: tell me the number (or set `SMS_ONLY_TO=<your 10-digit mobile>` in
   `/opt/jsk-be/.env` and `pm2 restart jsk-api`), and put the same number on your staff record (Staff → Edit).
   Until then `SMS_ONLY_TO=none` texts nobody, because demo staff and members have made-up numbers.
3. **Production access and spend limit** (needed before anyone else gets SMS): console → End User Messaging SMS →
   *Account settings* → *Request production access*, and Service Quotas → `TextMessageMonthlySpend` (Mumbai).
4. **DLT registration** (for the cheaper local route with a "JSVSOC"-style sender): register the society on a DLT
   portal (PAN, TAN, GSTIN, CIN, letter of authorisation), the sender ID and this template, then add the
   registration in End User Messaging and send me the Entity ID and Template ID:
   `{#var#} is your Jai Shri Vishnu Society sign-in code. It expires in {#var#} minutes. Do not share it with anyone.`
   (and the same with "approval code"). Until then the international route works (random sender, higher price).

### A3. Try the member portal (28 Dec 2026)

Demo members have made-up mobiles and no email, so none of them can receive a code yet. To try it: as the super
admin, open a member → Edit → put **your** email on the member, then go to `/member-login` and enter that member's
account number and the mobile shown on their profile. The code arrives by email. (Once SMS is on for your number,
set your own mobile on a member instead.)

## B. Decisions I took on your instruction (go with the suggested approaches); confirm or change

All are written up with the reasons in [`DECISIONS.md`](DECISIONS.md):

| Decision | In one line |
|---|---|
| DEC-01 | Business date = India calendar date; an approved day book **locks** that date; only today can be reopened (reason + code) |
| DEC-02 … DEC-05 | One day book for the whole society; opening cash from the cash ledger; approval refused if entries arrived after the count; a past day can still be counted and approved |
| DEC-06 … DEC-10 | Notifications through an outbox and a background worker; staff get in-app + email by their preferences; daily jobs (11 AM overdue scan with **automatic guarantor letters**, 6 PM branch cash summary if switched on, 7 PM summary) |
| DEC-11 | Uploads go through the API into S3 (S3Mock locally), private bucket, KYC views audited |
| DEC-12 | Reports as CSV, each file kept in S3 `exports/`, every export audited |
| DEC-13 | Help-desk tickets are answered **inside the app by the super admin** (not a vendor desk) |
| DEC-14, DEC-15 | Search with plain SQL scoped by permission; Audit Log for the super admin only |
| DEC-21 | Aadhaar is checked **in person** (originals + uploaded copy); the fake "verify with OTP" step is gone |
| DEC-22 | The menu and every page follow the signed-in person's permissions |
| DEC-23 | Sign-in and approval codes go by **SMS and email together**; either one arriving is enough (AWS End User Messaging) |
| DEC-24 | Deactivating a member settles everything at once: interest to date, FD premature rate, one payout, accounts closed; super admin with a code |
| DEC-25 | CSV import of members: all-or-nothing, every row checked first, members arrive as active with KYC pending; no balances imported (SKIP-MEM-11) |
| DEC-26 | Scheduled reports: daily / weekly / monthly at a set India time, the file goes to chosen staff by in-app notice and email |
| DEC-27 | Member portal: account number + mobile + code; read-only balances, passbooks and loans |

## C. Questions for the society (business rules)

The backend works with my best guess for each. Every guess is an assumption in
[`TRACKER.md`](TRACKER.md) §4 (**A1–A85**, marked ⚖). The ones from this round are A66–A85. These need an
answer before go-live:

| Question | Now | Tracker |
|---|---|---|
| Does each branch count its own cash at day end, or one count for the society? | One count for all branches | SKIP-DAY-1, A67 |
| Who bears a cash shortage, and should it be booked as a voucher? | Recorded with a note only | SKIP-DAY-3, A69 |
| Who gets which notification (approvers, overdue list, summaries)? | See A71–A75 | A71–A75 |
| Are KYC and loan documents mandatory before saving, or can they come later? | Optional at the API, the screens ask | A76 |
| Must the signed agreement be uploaded before a loan is issued? | Paper file accepted | SKIP-FILES-2 |
| Letter formats for the sanction letter, payoff letter, guarantor letter and receipts (for generated PDFs) | Browser print | SKIP-FILES-1 |
| TDS rules and Form 15G/H on deposit interest | Interest shown, TDS 0 | SKIP-REP-2 |
| How the society's own expenses (salaries, rent) and year-end closing are recorded | Not in the system yet | SKIP-REP-3, SKIP-REP-4 |
| Are help-desk tickets handled by the super admin (as built) or an outside vendor? | Super admin | A83, DEC-13 |
| The older open questions (login identifier, branch scoping, loan eligibility formula, rates…) | As in PRD §14 | TRACKER §3 and §4 |

## D. Repositories

| Item | State |
|---|---|
| `jsk-be` | **Public** at [github.com/jatin-vashisht/jsk-be](https://github.com/jatin-vashisht/jsk-be), branch `main` (one commit per module). The README has the full local setup, checked from a clean clone |
| `jsk-fe` | Committed on branch **`backend-integration`** of your **private** fork [github.com/jatin-vashisht/JSKCRM](https://github.com/jatin-vashisht/JSKCRM) (forked from Orgits/JSKCRM; `main` there is unchanged). To hand it back to Orgits, open a pull request from that branch. GitHub keeps forks of private repositories private |
| Licence | The public backend has **no licence file**, so by default others may read it but not reuse it. Add one only if you want to allow reuse (your call, or the society's) |
| Not in the repositories | `PRD.md`, `backend-plan.md` and the design screenshots stay in your local `jsk-crm/docs` folder (DEC-16). Say if they should go into a repository |

## E. Still to build (my side, no input needed unless noted)

- Production Docker image, compose file, Caddy, database backups to S3 (needs the EC2: A4).
- Generated PDFs, scheduled reports, member deactivation and account closure, interest posting, member
  portal: listed in [`TRACKER.md`](TRACKER.md) §3 with what each is waiting for.
