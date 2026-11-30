#!/usr/bin/env bash
# WIRED — auto-deploy: every minute, the server pulls the deploy branch (default: prod) from GitHub
# and restarts wired when it moved. Deploy = push to that branch.
#
# usage:  sudo ./deploy/setup-autoupdate.sh [branch]
#
# Needs: this folder cloned from GitHub, readable by its owner (for a private repo: a deploy key).
# Logs:  journalctl -u wired-update -f
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run it with sudo" >&2; exit 1; }

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_USER="$(stat -c %U "$APP_DIR")"
BRANCH="${1:-prod}"
as_app() { runuser -u "$APP_USER" -- "$@"; }

as_app git -C "$APP_DIR" ls-remote --exit-code origin "$BRANCH" >/dev/null \
  || { echo "! $APP_USER cannot read branch '$BRANCH' from $(as_app git -C "$APP_DIR" remote get-url origin): check the deploy key" >&2; exit 1; }
as_app git -C "$APP_DIR" fetch --quiet origin "$BRANCH"
as_app git -C "$APP_DIR" checkout --quiet -B "$BRANCH" "origin/$BRANCH"

cat > /etc/systemd/system/wired-update.service <<UNIT
[Unit]
Description=WIRED - pull $BRANCH from GitHub and restart if it changed
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=WIRED_BRANCH=$BRANCH
ExecStart=$APP_DIR/deploy/auto-update.sh
UNIT

cat > /etc/systemd/system/wired-update.timer <<UNIT
[Unit]
Description=WIRED - check GitHub for a new version every minute

[Timer]
OnBootSec=1min
OnUnitActiveSec=1min

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now wired-update.timer
echo "· auto-update on: pushes to '$BRANCH' go live within a minute"
echo "  logs: journalctl -u wired-update -f"
