# AWS setup: what to get from AWS and where to put it

The backend's file code (uploads and report exports) is written against **Amazon S3** already. Locally the
same code talks to **S3Mock**, a local stand-in from `docker compose`, the same way Mailpit stands in for
Brevo. Moving to AWS is **only a change to `jsk-be/.env` on the server**. No code changes.

Decision record: [`DECISIONS.md`](DECISIONS.md) DEC-11 (storage design) and DEC-12 (report files).
Plan background: [`../../docs/backend-plan.md`](../../docs/backend-plan.md) §7.

---

## 1. What you need to create in AWS (one time, ~20 minutes)

Use region **Asia Pacific (Mumbai) `ap-south-1`** for everything, so the data stays in India (backend plan
§1.2).

### 1.1 One S3 bucket for the app's files

| Setting | Value |
|---|---|
| Name | `jsk-crm-prod-files`. Names are global: if it's taken, add a suffix such as `jsk-crm-prod-files-jsv`. Whatever you choose goes into `S3_BUCKET` |
| Region | `ap-south-1` |
| Object Ownership | ACLs disabled (Bucket owner enforced), the default |
| Block **all** public access | **On** (all four boxes). The app never makes files public: browsers get them through the API after a permission check |
| Bucket Versioning | **On**: protects KYC documents and loan papers against accidental deletes or overwrites |
| Default encryption | SSE-S3 (Amazon S3 managed keys), the default and free. The app also asks for it on every upload |
| CORS | **None needed.** Uploads and downloads go through the API, not straight from the browser |

What the app stores there (the keys never contain names or ID numbers):

| Prefix | What | Written by |
|---|---|---|
| `kyc/YYYY/MM/<id>.<ext>` | Member photo, signature, Aadhaar and PAN copies; staff Aadhaar / PAN copies | Register member, Add staff (module 13) |
| `loans/YYYY/MM/<id>.<ext>` | Loan application, income proof, guarantor consent, signed agreement | New loan, loan Documents tab |
| `staff/YYYY/MM/<id>.<ext>` | Staff photos and profile photos | Add staff, Settings → My profile |
| `exports/YYYY/MM/<id>.csv` | Report downloads (trial balance, P&L, …) | Reports (module 14) |

**Optional lifecycle rule** (recommended): on prefix `exports/`, *expire current versions after 90 days*
and *delete noncurrent versions after 7 days*. Report files can always be generated again. **Don't** add an
expiry rule to `kyc/` or `loans/`: those documents are kept for as long as the society decides.

### 1.2 Permission for the app to use that bucket (pick one)

The app needs exactly these permissions on that one bucket and nothing else:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "JskCrmFiles",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::jsk-crm-prod-files/*"
    },
    {
      "Sid": "JskCrmBucketCheck",
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": "arn:aws:s3:::jsk-crm-prod-files"
    }
  ]
}
```

(Change `jsk-crm-prod-files` if you picked another name. `ListBucket` is only used by the start-up and
health check, `HeadBucket`.)

**Option A: EC2 instance role (recommended once the app runs on EC2).** No keys are stored anywhere.
1. IAM → Policies → Create policy → JSON → paste the policy above → name it `jsk-crm-files`.
2. IAM → Roles → Create role → *AWS service* → *EC2* → attach `jsk-crm-files` → name it `jsk-crm-app`.
3. EC2 → your instance → Actions → Security → **Modify IAM role** → `jsk-crm-app`.
4. In `.env`, leave `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` **empty**. The AWS SDK picks up the role
   automatically.

**Option B: access key (only if the app runs somewhere without an instance role, e.g. before the EC2
exists).**
1. Create the same `jsk-crm-files` policy as above.
2. IAM → Users → Create user `jsk-crm-app` (no console access) → attach `jsk-crm-files` directly.
3. User → Security credentials → **Create access key** → "Application running outside AWS" → copy the
   **Access key ID** and the **Secret access key**. AWS shows the secret only once.
4. Put both in `.env` (below). Rotate the key every 90 days. When you move to EC2, switch to Option A and
   delete the key.

### 1.3 Later, not needed by the code yet: a backups bucket

`jsk-crm-prod-backups` (same region, private, versioning on, lifecycle *expire after 30 days*) for the
database backups (backend plan §3.5, TRACKER SKIP-INFRA-3). The backup container is part of the production
compose work, which isn't built yet. Create the bucket then.

---

## 2. What to put where

### 2.1 `jsk-be/.env` on the server (the only place these values go)

```dotenv
# ── File storage (module 13) ─────────────────────────────
STORAGE_DRIVER=s3
S3_BUCKET=jsk-crm-prod-files        # the bucket name from 1.1
S3_REGION=ap-south-1
S3_ENDPOINT=                        # EMPTY for real AWS (only set for S3Mock / other S3-compatible servers)
S3_FORCE_PATH_STYLE=false           # false for AWS; true only for S3Mock
S3_ACCESS_KEY_ID=                   # Option B only (from 1.2); EMPTY with the EC2 role (Option A)
S3_SECRET_ACCESS_KEY=               # Option B only; EMPTY with the EC2 role
```

The app checks this at start-up and refuses to boot if it's wrong:
- `STORAGE_DRIVER=s3` without `S3_BUCKET` is refused.
- `STORAGE_DRIVER=local` with `NODE_ENV=production` is refused, so files can never end up on the
  container's disk by mistake.

Check it works on the server (writes, reads and deletes one small test file):

```bash
npm run storage:check        # or, in the container: node dist/scripts/storage-check.js
```

### 2.2 Where these values must **never** go

- **Not in git.** `.env` is git-ignored; only `.env.example`, with placeholder values, is committed.
- **Not in the frontend** (`jsk-fe`): the browser never talks to S3.
- **Not in docs, tickets or chat messages.** Keep a copy of the secret key (Option B) in a password
  manager.

### 2.3 Local development (what's already configured)

```dotenv
STORAGE_DRIVER=s3
S3_BUCKET=jsk-crm-dev-files
S3_REGION=ap-south-1
S3_ENDPOINT=http://localhost:9090   # S3Mock from docker compose (npm run infra:up)
S3_FORCE_PATH_STYLE=true
S3_ACCESS_KEY_ID=local              # any value: S3Mock doesn't check
S3_SECRET_ACCESS_KEY=local
```

Without Docker, `STORAGE_DRIVER=local` and `STORAGE_LOCAL_DIR=./storage` keep files in a local folder
instead.

---

## 3. The other values production needs (not AWS, same `.env`)

So that nothing is missed on go-live day:

| Variable | Production value | Where it comes from |
|---|---|---|
| `NODE_ENV` | `production` | — |
| `APP_URL` | `https://crm.<your-domain>` | Your domain (links in emails) |
| `CORS_ORIGINS` | `https://crm.<your-domain>` | Your domain |
| `COOKIE_SECURE` | `true` | — |
| `TRUST_PROXY_HOPS` | `1` | Caddy in front of the API |
| `OTP_PROVIDER` | `email` | — |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASSWORD` | `smtp-relay.brevo.com` / `587` / from Brevo / from Brevo | Brevo → SMTP & API (verify the domain with SPF/DKIM/DMARC first) |
| `MAIL_FROM` | `"JSK Society <no-reply@<your-domain>>"` | An address on the verified domain |
| `FIELD_ENCRYPTION_KEY` | output of `openssl rand -base64 32` | Generate once. **Back it up**: losing it makes Aadhaar/PAN/bank numbers unreadable |
| `DATABASE_URL` / `REDIS_URL` | the production containers | Production compose |
| `WORKER_ENABLED` | `false` in the API container; the worker container runs `node dist/worker.js` | Production compose |

## 4. Rough cost

At this society's size (a few thousand KYC files of up to 2 MB, a few hundred report files a month):

| Item | Cost |
|---|---|
| Storage (5–10 GB) | ≈ USD 0.25 a month |
| Requests | a few cents |
| Data transfer (EC2 → S3 in the same region) | free |

Versioning adds a little for replaced documents.
