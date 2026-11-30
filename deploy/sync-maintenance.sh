#!/usr/bin/env bash
# WIRED — the maintenance page, served by Caddy itself while wired restarts (an update, a crash):
#   · copies the page, its picture and its music to /var/www/wired-maintenance (Caddy can't read a home folder)
#   · writes /etc/caddy/wired-proxy.caddy, the proxy part every wired site block imports:
#     a restart is held for a few seconds, then the maintenance page shows until wired answers again
# Called by setup-https.sh, setup-domain.sh and auto-update.sh; reloads Caddy when the proxy part changed.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run it with sudo" >&2; exit 1; }
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DIR=/var/www/wired-maintenance

install -d -m 755 "$DIR"
install -m 644 "$APP_DIR/public/maintenance.html" "$DIR/index.html"
install -m 644 "$APP_DIR/assets/maintenance.jpg" "$DIR/maintenance.jpg"
install -m 644 "$APP_DIR/assets/corridors.mp3" "$DIR/corridors.mp3"

install -d /etc/caddy
NEW="$(mktemp)"
cat > "$NEW" <<CADDY
# written by wired/deploy/sync-maintenance.sh — edit that script, not this file
encode gzip
# the maintenance files: Caddy's own, so they're there while wired is down
handle_path /_maintenance/* {
	root * $DIR
	file_server
}
handle {
	# a restart takes a second or two: hold the requests that long rather than fail them
	reverse_proxy 127.0.0.1:3000 {
		lb_try_duration 8s
		lb_try_interval 250ms
	}
}
# still down after that: the maintenance page (it comes back to wired on its own)
handle_errors 502 503 504 {
	root * $DIR
	rewrite * /index.html
	header Cache-Control "no-store"
	file_server
}
CADDY
if ! cmp -s "$NEW" /etc/caddy/wired-proxy.caddy 2>/dev/null; then
  install -m 644 "$NEW" /etc/caddy/wired-proxy.caddy
  if systemctl is-active --quiet caddy && grep -q 'import /etc/caddy/wired-proxy.caddy' /etc/caddy/Caddyfile 2>/dev/null; then
    systemctl reload caddy && echo "· caddy    proxy config updated"
  fi
fi
rm -f "$NEW"
