#!/usr/bin/env bash
# WIRED — pull the deploy branch from GitHub and restart wired if it moved.
# Run every minute by wired-update.timer (see setup-autoupdate.sh); safe to run by hand: sudo ./deploy/auto-update.sh
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_USER="$(stat -c %U "$APP_DIR")"
BRANCH="${WIRED_BRANCH:-prod}"
as_app() { runuser -u "$APP_USER" -- "$@"; }   # git refuses repos owned by another user

cd "$APP_DIR"
as_app git fetch --quiet origin "$BRANCH"
OLD="$(as_app git rev-parse HEAD)"
NEW="$(as_app git rev-parse "origin/$BRANCH")"
[[ "$OLD" == "$NEW" ]] && exit 0

echo "· updating ${OLD:0:7} → ${NEW:0:7}: $(as_app git log -1 --format=%s "$NEW")"
as_app git reset --hard --quiet "$NEW"
if ! as_app git diff --quiet "$OLD" "$NEW" -- package.json package-lock.json; then
  echo "· dependencies changed: npm ci"
  as_app npm ci --omit=dev --no-audit --no-fund
fi
# the maintenance page first (Caddy serves it during the restart), then the restart itself
"$APP_DIR/deploy/sync-maintenance.sh" || echo "! maintenance page not updated" >&2
systemctl restart wired.service
sleep 2
systemctl is-active --quiet wired.service && echo "· wired restarted" || { echo "! wired failed to start: journalctl -u wired -n 30" >&2; exit 1; }
