#!/usr/bin/env bash
# Install or update Turntable on a Linux server with systemd (Ubuntu, Debian, Raspberry Pi OS, ...).
#
#   git clone <this repo> && cd turntable-music-player
#   sudo ./deploy/install.sh          installs to /opt/turntable, or updates it (keeps config, music, data)
#
# Layout: /opt/turntable/{config,music,data} owned by the "turntable" system user.
set -euo pipefail

APP=${TURNTABLE_HOME:-/opt/turntable}
SRC=$(cd "$(dirname "$0")/.." && pwd)

[ "$(id -u)" = 0 ] || { echo "Run with sudo: sudo $0"; exit 1; }
command -v node >/dev/null || { echo "Install Node.js 20.11 or newer first (https://nodejs.org)."; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=11)?0:1)' \
  || { echo "Node.js 20.11 or newer is needed (found $(node --version))."; exit 1; }

id turntable >/dev/null 2>&1 || useradd --system --home-dir "$APP" --shell /usr/sbin/nologin turntable
mkdir -p "$APP"

if [ "$SRC" != "$APP" ]; then
  echo "==> Copying code to $APP"
  for f in server.mjs access.mjs build.mjs setup.mjs demo.mjs package.json package-lock.json; do
    install -m 644 "$SRC/$f" "$APP/$f"
  done
  rm -rf "$APP/public.new" && cp -r "$SRC/public" "$APP/public.new"
  rm -rf "$APP/public" && mv "$APP/public.new" "$APP/public"
  mkdir -p "$APP/config" && cp "$SRC"/config/*.example.json "$APP/config/"
fi
mkdir -p "$APP/config" "$APP/music" "$APP/data"

echo "==> Installing the library builder's dependency"
(cd "$APP" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)

chown -R turntable:turntable "$APP"
chmod 700 "$APP/config"

echo "==> Installing systemd services"
install -m 644 "$SRC"/deploy/systemd/turntable.service "$SRC"/deploy/systemd/turntable-access.service /etc/systemd/system/
systemctl daemon-reload

if [ ! -f "$APP/config/access.json" ]; then
  cat <<NEXT

Installed. Three steps left:
  1. Settings and password:   sudo -u turntable node $APP/setup.mjs
  2. Your music:              copy it to $APP/music/<Artist>/<Album>/, then
                              sudo chown -R turntable:turntable $APP/music
                              sudo -u turntable npm --prefix $APP run build
  3. Start:                   sudo systemctl enable --now turntable turntable-access
NEXT
  exit 0
fi

echo "==> Restarting"
systemctl enable turntable turntable-access >/dev/null 2>&1
systemctl restart turntable turntable-access
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:4680/health >/dev/null 2>&1; then
    echo "Up: $(curl -fsS http://127.0.0.1:4680/health)"
    exit 0
  fi
  sleep 0.5
done
echo "The player did not answer on 127.0.0.1:4680. Check: journalctl -u turntable -n 50"
exit 1
