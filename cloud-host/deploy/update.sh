#!/usr/bin/env bash
# After each crft Play release, as root:  bash update.sh <version>   (e.g. bash update.sh v2.2.1)
# The lounges here run the same version as the lounge PCs. If the new version does not answer, the one before is put back.
set -euo pipefail
VERSION="${1:?usage: bash update.sh <version tag>}"
ROOT=/opt/crft-play
APP="$ROOT/app"
SERVICE=/etc/systemd/system/crft-play.service
BEFORE="$(git -C "$APP" rev-parse HEAD)"
alive() { for i in $(seq 1 20); do curl -fsS http://127.0.0.1:8092/healthz && return 0; sleep 0.5; done; return 1; }
git -C "$APP" fetch --tags --force
cp "$SERVICE" "$ROOT/service.before"
git -C "$APP" checkout --quiet "$VERSION"
cp "$APP/cloud-host/deploy/crft-play.service" "$SERVICE"; systemctl daemon-reload
systemctl restart crft-play
if alive; then echo; echo "Updated to $VERSION"; else
  journalctl -u crft-play -n 30 --no-pager
  git -C "$APP" checkout --quiet "$BEFORE"
  cp "$ROOT/service.before" "$SERVICE"; systemctl daemon-reload; systemctl restart crft-play
  alive && echo && echo "$VERSION did not start: the version before is running again"; exit 1
fi
