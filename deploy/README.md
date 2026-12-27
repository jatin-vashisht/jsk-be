# Deploying the test environment (DEC-17)

The API and the background worker run on an **EC2** behind nginx (HTTPS). The database is **Neon**, email goes through
**Brevo**, and the frontend is on **Vercel**, which forwards `/api/v1/*` to the API (so the session cookie stays
first-party on the Vercel address).

```
browser ──https──► Vercel (Next.js) ──/api/v1/*──https──► nginx on the EC2 ──► jsk-api :4000 ──► Neon (Postgres)
                                                                        └──► jsk-worker ──► Redis (local) · Brevo
```

## 1. What the owner provides

| Item | Where it goes |
|---|---|
| EC2 in Mumbai (ap-south-1): Ubuntu 24.04, t3.micro or t3.small, 20 GB gp3, Elastic IP, ports 22 (owner's IP)/80/443, reachable as `ssh jsk` | Steps 2–5 |
| Neon connection string (Postgres 16, AWS Singapore), in `jsk-crm/secrets/neon.env` as `DATABASE_URL=…` | Copied into `/opt/jsk-be/.env` |
| Brevo API key and verified sender (reused from the owner's existing Brevo account). **Add the server's IP under Brevo → Security → Authorised IPs**, or Brevo answers 401 "unrecognised IP address" and no sign-in code is sent | `BREVO_API_KEY`, `MAIL_FROM` |
| The owner's email for sign-in codes (demo staff get plus-addresses of it) | `DEMO_STAFF_EMAIL` |

## 2. Prepare the server (once)

```bash
scp deploy/server-setup.sh jsk:/tmp/ && ssh jsk 'bash /tmp/server-setup.sh'
ssh jsk 'git clone https://github.com/jatin-vashisht/jsk-be.git /opt/jsk-be'
```

## 3. The API's host name and HTTPS

Until the society has a domain, use the free `sslip.io` name of the server's public IP: for `13.250.10.20` it is
`13-250-10-20.sslip.io` (it resolves to that IP by itself). If the IP can change, attach an Elastic IP first.

```bash
ssh jsk "sudo cp /opt/jsk-be/deploy/nginx-jsk-api.conf /etc/nginx/conf.d/jsk-api.conf && sudo sed -i 's/API_HOST/13-250-10-20.sslip.io/' /etc/nginx/conf.d/jsk-api.conf && sudo nginx -t && sudo systemctl reload nginx"
ssh jsk "sudo certbot --nginx -d 13-250-10-20.sslip.io --non-interactive --agree-tos --register-unsafely-without-email --redirect"
```

## 4. `/opt/jsk-be/.env` on the server

Generate the encryption key once and **keep a copy in a password manager** (losing it makes the stored Aadhaar, PAN and
bank numbers unreadable): `openssl rand -base64 32`.

```ini
NODE_ENV=production
PORT=4000
APP_URL=https://<vercel address>
CORS_ORIGINS=https://<vercel address>
TRUST_PROXY_HOPS=2                 # Vercel, then nginx
DATABASE_URL=<Neon's DIRECT address (host without -pooler), ending ?sslmode=verify-full>
DATABASE_POOL_MAX=10
REDIS_URL=redis://127.0.0.1:6379/0
COOKIE_SECURE=true
OTP_PROVIDER=email
MAIL_DRIVER=brevo
BREVO_API_KEY=<from the Brevo account>
MAIL_FROM="JSK Society <noreply@example.org>"
FIELD_ENCRYPTION_KEY=<openssl rand -base64 32>
STORAGE_DRIVER=local               # or s3 with S3_BUCKET / S3_REGION (docs/AWS-SETUP.md)
STORAGE_LOCAL_DIR=/opt/jsk-be/storage
STORAGE_ALLOW_LOCAL_IN_PRODUCTION=true
SWAGGER_ENABLED=false
# Test deployment with demo data (npm run setup -- --demo):
DEMO_STAFF_EMAIL=<owner email>
SETUP_DEMO_PASSWORD=<10+ characters, upper and lower case and a digit>
```

For a real go-live, leave out the two demo lines and set `SETUP_ADMIN_USERNAME`, `SETUP_ADMIN_NAME`,
`SETUP_ADMIN_EMAIL`, `SETUP_ADMIN_MOBILE`, `SETUP_ADMIN_PASSWORD` instead: the first run creates that super admin.

Use Neon's **direct** address, not the `-pooler` one: the API is a long-running process with its own pool of
`DATABASE_POOL_MAX` connections, so PgBouncer adds nothing (the code only uses transaction-scoped advisory locks, so
the pooler would also work). Drop `channel_binding=require` from what Neon gives you and write `sslmode=verify-full`:
`pg` already treats `require` as `verify-full` and warns about it.

On the server, sign-in codes are always emailed (`OTP_PROVIDER=email`; the app refuses the mock code in production),
so **nobody can sign in until Brevo accepts the server** (see the table in step 1).

## 5. Deploy, and every update after that

```bash
ssh jsk 'bash /opt/jsk-be/deploy/deploy.sh --demo'    # without --demo for a real go-live
```

It pulls `main`, installs, builds, runs the migrations and the first-run set-up (`dist/scripts/setup.js`, idempotent),
restarts the app under PM2 (which also starts it at boot) and checks `/api/v1/health`. On the t3.micro the API and the
background jobs run as one process, `jsk-api`, with a memory cap (`deploy/ecosystem.config.cjs`); on 2 GB or more,
run `JSK_SPLIT_WORKER=1 bash deploy/deploy.sh` to give the jobs their own process, `jsk-worker`.

## 6. The frontend on Vercel

From `jsk-fe` (branch `backend-integration`):

```bash
vercel link                                   # once: create / pick the project
vercel env add API_URL production             # https://13-250-10-20.sslip.io
vercel deploy --prod
```

`API_URL` is read at build time (Next.js rewrites), so redeploy after changing it.

## 7. Checks

- `https://<api host>/api/v1/health` → `{"status":"ok",…}`.
- Sign in on the Vercel address as `krishna.v` with `SETUP_DEMO_PASSWORD`; the code arrives at `owner+krishna.v@…`.
- `ssh jsk 'pm2 status && pm2 logs --lines 50'` for the processes and their logs.
