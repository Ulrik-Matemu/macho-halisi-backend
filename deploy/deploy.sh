#!/usr/bin/env bash
# Build and (re)start the API. Run as root from the backend checkout that
# lives in /opt/macho-halisi/backend:   bash deploy/deploy.sh
set -euo pipefail
APP_USER=machohalisi
APP_DIR=/opt/macho-halisi/backend
cd "$APP_DIR"

[ -f /etc/macho-halisi/api.env ] || { echo "Missing /etc/macho-halisi/api.env (copy deploy/api.env.example)"; exit 1; }

# Full install: prisma + typescript are devDependencies needed to build/migrate.
sudo -u "$APP_USER" npm ci
sudo -u "$APP_USER" npx prisma generate
sudo -u "$APP_USER" npm run build

# Apply committed migrations only (never `migrate dev` in production).
set -a; . /etc/macho-halisi/api.env; set +a

# Safety net: dump the database before any migration can touch it. The dump
# is written as the postgres user (peer auth); a failure here aborts the deploy.
PRE_DUMP=/var/backups/macho-halisi/pre-deploy-$(date +%Y%m%d-%H%M%S).dump
echo "→ Pre-migration dump: $PRE_DUMP"
sudo -u postgres pg_dump -Fc macho_halisi -f "$PRE_DUMP"
test -s "$PRE_DUMP" || { echo "pre-migration dump is empty — aborting"; exit 1; }
find /var/backups/macho-halisi -name 'pre-deploy-*.dump' -mtime +30 -delete

sudo -u "$APP_USER" --preserve-env=DATABASE_URL npx prisma migrate deploy

install -m 644 deploy/macho-halisi-api.service /etc/systemd/system/macho-halisi-api.service
systemctl daemon-reload
systemctl enable macho-halisi-api
systemctl restart macho-halisi-api
sleep 3
systemctl --no-pager --lines=15 status macho-halisi-api || true
curl -fsS http://127.0.0.1:4000/health && echo && echo "API healthy"
