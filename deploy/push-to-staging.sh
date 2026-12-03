#!/usr/bin/env bash
# Deploy a TAGGED API release to the client server (staging today, production
# after cut-over; same machine).
#
#   cd macho-halisi-backend && bash deploy/push-to-staging.sh v1.0.0
#
# Refuses unless the tag exists locally and on origin, the working tree is
# clean and HEAD is exactly that tag. Only `git archive <tag>` is uploaded
# (never your .env, node_modules or uncommitted changes); the server keeps its
# own /etc/macho-halisi/api.env. You are asked once for the webdev sudo
# password. See docs/06-staging-server-runbook.md.
set -euo pipefail
TAG="${1:-}"
HOST="${HOST:-macho-staging}"
cd "$(dirname "$0")/.."

die() { echo "✗ $*" >&2; exit 1; }

[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "usage: bash deploy/push-to-staging.sh vMAJOR.MINOR.PATCH"
git rev-parse -q --verify "refs/tags/$TAG" >/dev/null || die "tag $TAG does not exist locally"
[ -z "$(git status --porcelain)" ] || die "working tree is not clean; deploys come from tags only"
[ "$(git rev-parse HEAD)" = "$(git rev-list -n1 "$TAG")" ] || die "HEAD is not at $TAG (run: git checkout $TAG)"
git ls-remote --exit-code --tags origin "refs/tags/$TAG" >/dev/null 2>&1 || die "tag $TAG is not on origin (run: git push origin $TAG)"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "→ Exporting $TAG"
git archive "$TAG" | tar -x -C "$TMP"
echo "$TAG" > "$TMP/.release"

echo "→ Uploading to $HOST:/tmp/macho-backend"
rsync -az --delete "$TMP"/ "$HOST":/tmp/macho-backend/

echo "→ Installing into /opt and redeploying (sudo password for webdev)"
ssh -t "$HOST" 'sudo bash -c "
  rsync -a --delete --exclude node_modules --exclude dist --exclude scripts/data/backups \
        /tmp/macho-backend/ /opt/macho-halisi/backend/ &&
  chown -R machohalisi:machohalisi /opt/macho-halisi &&
  bash /opt/macho-halisi/backend/deploy/deploy.sh
"'

echo "→ Public health check"
curl -fsS "http://$(ssh -G "$HOST" | awk '/^hostname /{print $2}')/health" && echo
echo "✓ API $TAG deployed"
