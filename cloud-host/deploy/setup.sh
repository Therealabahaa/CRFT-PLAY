#!/usr/bin/env bash
# Puts crft Play's lounges (play.crft.live) on crft's server, beside crft cafe and crft store, as root:  bash setup.sh <version>   (e.g. bash setup.sh v2.2.0)
# Before: Cloudflare DNS, an A record "play" → the server's IP, "DNS only" (grey cloud), and the code in /opt/crft-play/repo.git (README.md).
# Nothing of the other two is changed: this has its own user, folder, port and Caddy file. (On a server without crft store's setup, one "import"
# line is added at the top of the Caddyfile; the file is kept as Caddyfile.before-play.)
set -euo pipefail
VERSION="${1:?usage: bash setup.sh <version tag, e.g. v2.2.0>}"
ROOT=/opt/crft-play
HERE="$(cd "$(dirname "$0")" && pwd)"

node -e "const s=require('node:sqlite'); if(!new s.DatabaseSync(':memory:').createSession) throw new Error('Node 24 or newer is needed')"
command -v caddy >/dev/null || { echo "Caddy is not on this server: run crft cafe's cloud-host/deploy/setup.sh first"; exit 1; }
if ss -ltn | grep -q '127.0.0.1:8092 ' && ! systemctl is-active --quiet crft-play; then echo "Port 8092 is taken by something else"; exit 1; fi

id crftplay >/dev/null 2>&1 || useradd --system --home "$ROOT" --shell /usr/sbin/nologin crftplay
mkdir -p "$ROOT/host-data"
[ -d "$ROOT/app/.git" ] || git clone "$ROOT/repo.git" "$ROOT/app"
git -C "$ROOT/app" fetch --tags --force
git -C "$ROOT/app" checkout --quiet "$VERSION"
chown -R crftplay:crftplay "$ROOT/host-data"      # the code stays root's: the service only reads it
chmod 700 "$ROOT/host-data"                       # the lounges' keys and data are in here

cp "$HERE/crft-play.service" /etc/systemd/system/crft-play.service
systemctl daemon-reload
systemctl enable crft-play
systemctl restart crft-play
for i in $(seq 1 20); do curl -fsS http://127.0.0.1:8092/healthz && break; sleep 0.5; [ "$i" = 20 ] && { journalctl -u crft-play -n 30 --no-pager; exit 1; }; done; echo

# HTTPS: the new site is tried out before Caddy is told, so a mistake here can't take cafe.crft.live or shop.crft.live down
mkdir -p /etc/caddy/sites
cp "$HERE/play.caddy" /etc/caddy/sites/play.caddy
CHANGED=''
if ! grep -q '^import sites/\*\.caddy' /etc/caddy/Caddyfile; then
  cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-play
  { echo 'import sites/*.caddy'; echo; cat /etc/caddy/Caddyfile.before-play; } > /etc/caddy/Caddyfile
  CHANGED=1
fi
if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
  [ -n "$CHANGED" ] && cp /etc/caddy/Caddyfile.before-play /etc/caddy/Caddyfile
  rm -f /etc/caddy/sites/play.caddy
  echo "Caddy refused the new site: put back as it was"; exit 1
fi
systemctl reload caddy
echo "crft Play's server is up. Check https://play.crft.live/healthz from your browser."
