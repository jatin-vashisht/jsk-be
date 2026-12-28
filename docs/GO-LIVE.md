# Go-live checklist

Status on **27 Dec 2026**. This page lists what still stands between the code and a production deployment on AWS,
on my side and on yours. The plan for the first (test) deployment is decided: section 1 and `DECISIONS.md` DEC-17.

**The test deployment is live (27 Dec 2026, DEC-20):**
- Staff app: **https://jsk-crm.vercel.app** (Vercel, functions in Mumbai), forwarding `/api/v1` to the API.
- API: **https://15-252-53-196.sslip.io** (EC2 t3.micro, Mumbai, PM2 `jsk-api` with the jobs inside), database on
  Neon (`jsk-crm`, Singapore), email through the owner's Brevo account.
- Demo data and 12 demo staff: sign in with a username (e.g. `krishna.v`, super admin) and `SETUP_DEMO_PASSWORD`
  from `jsk-crm/secrets/jsk-server.env`; the code arrives at `<owner>+<username>@gmail.com`.
- Updating: backend `ssh jsk 'bash /opt/jsk-be/deploy/deploy.sh'` (pulls `main`); frontend `vercel deploy --prod`
  from `jsk-fe` on `backend-integration`.

---

## 1. Decided plan for the test deployment (DEC-17, 27 Dec)

| Part | Choice | Notes |
|---|---|---|
| Backend (API + worker) | A **new EC2** from the owner | Not the existing shared server. **Mumbai (ap-south-1)**, owner's choice (DEC-19). t3.micro (1 GB, API and jobs in one process, 2 GB swap) or t3.small, Ubuntu 24.04, 20 GB gp3 disk, Elastic IP, ports 22 (owner's IP), 80, 443 |
| Database | **Neon**, Postgres 16, region AWS Singapore | Neon has no Mumbai region. The earlier RDS recommendation is kept below for the record |
| Email and sign-in codes | **Brevo web API** with an API key | Same account and verified sender as the owner's other project. Every sign-in and approval code goes by email |
| Member SMS | Later | Needs DLT registration (section 2) |
| Frontend | **Vercel** (Hobby plan for testing; Pro for real use, because Hobby is non-commercial only) | `/api/v1/*` is forwarded to the API, so the cookie stays first-party |
| API address | Free `sslip.io` host name + Let's Encrypt | Switch to the society's domain later |
| Data | Demo data for this test | A real go-live starts clean |
| Order | Merge the 12 upstream frontend commits and change the backend to match, then deploy | |

**Neon notes:**
- Use the connection string with `sslmode=require`.
- The free plan suspends the database after a few idle minutes, and the first request after that waits a
  moment while it wakes. The API must survive dropped idle connections (SKIP-INFRA-5).

**Earlier recommendation, not taken:** Amazon RDS in Mumbai, for built-in point-in-time restore, data kept in India
and the same network as the server. Neon was chosen instead (DEC-17). For a real go-live, check Neon's backup
retention on the chosen plan, or keep a nightly `pg_dump` to S3.

---

## 2. Member SMS (later)

| What | State today | What it needs |
|---|---|---|
| Member portal login (account no + mobile + code) | **Built 28 Dec (DEC-27).** Read-only: balances, passbooks, loans and EMI schedules. The code goes by email when the member has one on record, and by SMS once SMS is switched on for their number | Members need an email on record until SMS is live; SMS needs the sandbox steps (OWNER-ACTIONS §A2) and, for normal delivery, DLT |
| Member SMS: receipts, EMI reminders, guarantor notices, welcome message | Not built (SKIP-NOTIF-1, SKIP-CASH-1, SKIP-MEM-9, SKIP-LOAN-2) | The same DLT registration |

**DLT (TRAI rule for SMS to Indian numbers):**
- **What it requires:** every business SMS must carry the sender's registered entity ID, a registered sender header
  (for example `JSVSOC`) and a pre-approved template. Without it, messages go out over international routes, which
  cost much more and are often blocked.
- **Who registers:** the society, on a DLT portal, with its registration certificate, PAN and an authorised
  signatory. It takes 1–4 weeks and costs about ₹5,900 (the backend plan's figures, so check them again).
- **Start it about a month before members should get SMS.**

---

## 3. Before the test deployment: my side

| # | Item | Why |
|---|---|---|
| B0 | **Merge the 12 upstream frontend commits** and change the backend to match (account numbers, 1.5 % a month loans with a late fee, part-payment, top-up, no share capital, the new registration form, new pages) | The owner chose to merge before deploying (DEC-17) |
| B1 | **Production set-up on the EC2:** build off the server and copy it over; API and worker as services that restart on failure and at boot; Redis; nginx or Caddy for HTTPS on the sslip.io name; a migration step on every deploy; log rotation | There is nothing to deploy without it |
| B2 | **First-run set-up command for production.** It loads the roles and permissions, branches, schemes and rates, and creates the first super admin, who must change the password at first sign-in. For this test it can also load the demo data, with sign-in codes going to the owner's email. `db:seed` refuses to run in production | Without it, a production database starts empty and nobody can sign in |
| B3 | **Brevo web-API mail driver** (`MAIL_DRIVER=brevo`, `BREVO_API_KEY`) next to the existing SMTP one | The owner's Brevo set-up uses an API key, not an SMTP login |
| B4 | Database connection resilience and SSL for Neon (SKIP-INFRA-5) | Neon drops idle connections when it suspends; the API must reconnect instead of hanging or crashing |
| B5 | **Request rate limits** on the sign-in and code endpoints (SKIP-AUTH-7). Per-account lockout and code resend limits already exist; limits per IP address don't | The API will be on the public internet. The session cookies are already `SameSite=Lax` on one origin, which blocks cross-site form posts |
| B6 | Vercel project: `API_URL` pointing at the API, function region next to the API | Connects the two |
| B7 | Uptime check and error alerts (UptimeRobot and Sentry, both free) | Lets you know when the app is down. Can follow the first test |

## 4. Before the test deployment: your side

| # | Item | Notes |
|---|---|---|
| O1 | **New EC2** (section 1) and an `ssh jsk` entry for it | ✅ Done 27 Dec |
| O2 | **Neon project** in AWS Singapore, Postgres 16. Put its connection string in `jsk-crm/secrets/neon.env` as `DATABASE_URL=…`; I copy the file to the server without opening it | ✅ Done 27 Dec: created through the Neon MCP at the owner's request (`jsk-crm`, curly-surf-58108122) |
| O3 | **File storage:** an S3 bucket in Mumbai the app can use ([`AWS-SETUP.md`](AWS-SETUP.md)) | **Done 28 Dec (DEC-29):** bucket `jsk-crm-prod-files` (Mumbai, private, versioned, encrypted); the server uses IAM user `jsk-crm-files`, limited to that bucket |
| O4 | Sender address: JSK emails come from the existing Brevo account's verified sender unless you want another | ✅ The owner's Brevo account (API key from the owner, 27 Dec); Brevo shows a brevosend.com address with the owner's Gmail as reply-to until a domain is set up |
| O5 | `FIELD_ENCRYPTION_KEY`: I generate it on the server; you keep a copy in a password manager | ✅ Generated on the server; copy in `jsk-crm/secrets/jsk-server.env`. If it is lost, the stored Aadhaar, PAN and bank numbers can't be read |

**Before the real go-live (not needed for the test):**
- The society's real data for the first-run set-up: name, registration number, address, branches, the super admin, rates and limits.
- **Data migration (PRD Q19):** existing members, deposits and running loans to bring in? If yes, an import with opening balances has to be built (SKIP-MEM-8). It could be the biggest remaining item.
- A domain for the app and the API, and Vercel Pro.
- The business-rule questions in [`OWNER-ACTIONS.md`](OWNER-ACTIONS.md) §C.

## 5. Not needed on day one, but due soon after

| Item | Needed by | Tracker |
|---|---|---|
| Compulsory deposit auto-debit on the 10th, RD auto-debit | The first 10th after go-live. Staff can post these by hand until then | SKIP-DEP-3 |
| Savings, RD and FD interest posting; FD maturity | The first quarter end (31 Mar 2027) or the first FD maturity, whichever comes first | SKIP-DEP-3 |
| Expense vouchers and year-end closing | 31 Mar 2027 (end of the financial year) | SKIP-REP-3, SKIP-REP-4 |
| Account closure and member exit settlement | The first member who leaves | SKIP-DEP-5, SKIP-MEM-3 |
| Reversing a loan disbursal or a loan's final payment | The first mistake | SKIP-LOAN-5, SKIP-CASH-2 |
| Cheque clearing | Only if the society accepts cheques | SKIP-CASH-4 |
| TDS and Form 15G/H | Ask the society's CA whether it applies | SKIP-REP-2 |
| Edit-staff screen (frontend; the API is ready) | The first change to a staff member's details | SKIP-FE-1 |
| Receipts and letters as PDF files | Browser printing works until then | SKIP-FILES-1 |

## 6. Can wait

Member SMS and WhatsApp, scheduled reports, holiday calendar, a separate day book per branch, note-wise cash count,
the audit-log hash chain, fuzzy name search, webcam staff photo, city names in "Where you're signed in". The full list
with what each item waits for is in [`TRACKER.md`](TRACKER.md) §3.
