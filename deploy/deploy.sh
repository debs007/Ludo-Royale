#!/usr/bin/env bash
# Zero-downtime deploy (run as the app user from the repo root):
#   bash deploy/deploy.sh            # build, migrate, publish static files, reload processes
# Requires apps/backend/.env (see apps/backend/.env.example) and optional apps/web/.env.production.
set -euo pipefail
cd "$(dirname "$0")/.."

WEB_ROOT=${WEB_ROOT:-/var/www/ludo/web}
ADMIN_ROOT=${ADMIN_ROOT:-/var/www/ludo/admin}

echo "→ Installing dependencies"
npm ci --no-audit --no-fund

echo "→ Running tests"
npm run build -w @ludo/engine && npm run test

echo "→ Building engine, backend, player app and admin"
npm run build

echo "→ Applying database migrations"
(cd apps/backend && node dist/migrate.js)

echo "→ Seeding roles, permissions, default tables and bots (idempotent)"
(cd apps/backend && node dist/seed.js)

echo "→ Publishing static builds"
rsync -a --delete apps/web/dist/ "$WEB_ROOT"/
rsync -a --delete apps/admin/dist/ "$ADMIN_ROOT"/

echo "→ Reloading processes (graceful)"
pm2 startOrReload deploy/ecosystem.config.cjs --env production
pm2 save

echo "→ Health check"
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:4000/ready >/dev/null; then echo "✓ API ready"; break; fi
  sleep 1
  [[ $i == 20 ]] && { echo "✗ API did not become ready"; pm2 logs --lines 50 --nostream; exit 1; }
done
curl -fsS http://127.0.0.1:4100/health >/dev/null && echo "✓ Socket gateway healthy"
echo "✓ Deploy complete"
