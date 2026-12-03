#!/usr/bin/env bash
# Push the local backend code to the staging server and redeploy it.
#
#   cd macho-halisi-backend && bash deploy/push-to-staging.sh
#
# Needs the "macho-staging" SSH host alias (docs/06-staging-server-runbook.md §1).
# You are asked for the webdev sudo password once. Your local .env, node_modules,
# dist and .git are never uploaded; the server keeps its own /etc/macho-halisi/api.env.
set -euo pipefail
HOST="${HOST:-macho-staging}"
cd "$(dirname "$0")/.."

EXCLUDES=(--exclude node_modules --exclude dist --exclude .env --exclude .git --exclude scripts/data/backups)

echo "→ Uploading code to $HOST:/tmp/macho-backend"
rsync -az --delete "${EXCLUDES[@]}" ./ "$HOST":/tmp/macho-backend/

echo "→ Installing into /opt and redeploying (sudo password for webdev)"
ssh -t "$HOST" 'sudo bash -c "
  rsync -a --delete --exclude node_modules --exclude dist --exclude scripts/data/backups \
        /tmp/macho-backend/ /opt/macho-halisi/backend/ &&
  chown -R machohalisi:machohalisi /opt/macho-halisi &&
  bash /opt/macho-halisi/backend/deploy/deploy.sh
"'

echo "→ Public health check"
curl -fsS "http://$(ssh -G "$HOST" | awk '/^hostname /{print $2}')/health" && echo
