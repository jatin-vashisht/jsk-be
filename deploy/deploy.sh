#!/usr/bin/env bash
# Deploy (or update) the API on the EC2 from GitHub: pull, install, build, migrate + first-run set-up, restart.
# Usage on the server: bash /opt/jsk-be/deploy/deploy.sh [--demo]
set -euo pipefail
cd /opt/jsk-be
git fetch --quiet origin main && git reset --hard origin/main
npm ci --no-audit --no-fund
# The type check needs about 650 MB; Node allows about 450 MB on a 1 GB server, so raise it (the swap covers the rest).
NODE_OPTIONS=--max-old-space-size=1536 npm run build
npm prune --omit=dev --no-audit --no-fund
node dist/scripts/setup.js "$@"      # migrations + reference data (+ first super admin, or demo data with --demo)
pm2 startOrReload deploy/ecosystem.config.cjs --update-env
# One process on the t3.micro: remove a separate worker left from an earlier split run.
[ "${JSK_SPLIT_WORKER:-}" = "1" ] || pm2 delete jsk-worker >/dev/null 2>&1 || true
pm2 save
curl -fsS http://127.0.0.1:4000/api/v1/health && echo " ← API healthy"
