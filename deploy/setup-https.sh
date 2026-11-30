#!/usr/bin/env bash
# WIRED — https setup: DuckDNS domain + Caddy (automatic Let's Encrypt) + systemd services.
#
# usage:
#   sudo ./deploy/setup-https.sh                                  → https on your public IP (no domain)
#   sudo ./deploy/setup-https.sh <duckdns-subdomain> <duckdns-token> → https on a DuckDNS domain
#
# IP mode uses Let's Encrypt IP certificates (6-day "shortlived" profile, renewed by Caddy).
# If your public IP changes, re-run this script and share the new address.
#
# Works at home (Arch, behind a router) and on a VPS (Debian/Ubuntu, Fedora, Arch).
# Before running: at home, forward TCP 80 and 443 on the router to this PC;
# on a VPS, open TCP 80 and 443 in the provider's firewall (ufw is handled here).
set -euo pipefail

pkg_install() {
  if command -v pacman >/dev/null; then pacman -S --needed --noconfirm "$@"
  elif command -v apt-get >/dev/null; then apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
  elif command -v dnf >/dev/null; then dnf install -y "$@"
  else echo "no known package manager: install $* by hand" >&2; exit 1; fi
}

SUB="${1:-}"
TOKEN="${2:-}"
if [[ -n "$SUB" && -z "$TOKEN" ]]; then
  echo "usage: sudo $0 [<duckdns-subdomain> <duckdns-token>]" >&2
  exit 1
fi
if [[ -n "$SUB" ]]; then
  MODE=domain
  SUB="${SUB%.duckdns.org}"
  DOMAIN="$SUB.duckdns.org"
else
  MODE=ip
  DOMAIN="$(curl -4 -fsS --max-time 10 https://api.ipify.org)"
  [[ "$DOMAIN" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || { echo "could not find the public IP" >&2; exit 1; }
fi
if [[ $EUID -ne 0 ]]; then
  echo "run it with sudo" >&2
  exit 1
fi

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_USER="$(stat -c %U "$APP_DIR")"
APP_GROUP="$(stat -c %G "$APP_DIR")"
[[ "$APP_USER" == root ]] && echo "! the app folder belongs to root, so wired would run as root: better clone it as a normal user"
command -v node >/dev/null || pkg_install nodejs npm
NODE="$(command -v node)"
if [[ ! -d "$APP_DIR/node_modules" ]]; then
  echo "· installing node packages"
  (cd "$APP_DIR" && sudo -u "$APP_USER" npm ci --omit=dev)
fi

echo "· domain   $DOMAIN"
echo "· app      $APP_DIR (runs as $APP_USER)"

# 1. (domain mode) point the domain at this connection, and keep it updated every 5 minutes
if [[ $MODE == domain ]]; then
install -m 600 /dev/null /etc/wired-duckdns.env
printf 'DUCKDNS_DOMAIN=%s\nDUCKDNS_TOKEN=%s\n' "$SUB" "$TOKEN" > /etc/wired-duckdns.env

cat > /etc/systemd/system/wired-duckdns.service <<EOF
[Unit]
Description=WIRED - update DuckDNS with the current public IP
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
EnvironmentFile=/etc/wired-duckdns.env
ExecStart=/bin/sh -c 'curl -fsS "https://www.duckdns.org/update?domains=\${DUCKDNS_DOMAIN}&token=\${DUCKDNS_TOKEN}&ip=" | grep -q OK'
EOF

cat > /etc/systemd/system/wired-duckdns.timer <<EOF
[Unit]
Description=WIRED - update DuckDNS every 5 minutes

[Timer]
OnBootSec=30s
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
EOF
fi

# 2. the chat itself, only reachable through Caddy
if [[ ! -f /etc/wired.env ]]; then
  install -m 600 /dev/null /etc/wired.env
  {
    echo "HOST=127.0.0.1"
    echo "PORT=3000"
    # fixed secret so logins survive restarts
    echo "SESSION_SECRET=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    echo "# ICE_SERVERS=[{\"urls\":\"stun:stun.l.google.com:19302\"}]"
  } > /etc/wired.env
fi

cat > /etc/systemd/system/wired.service <<EOF
[Unit]
Description=WIRED chat
After=network.target

[Service]
User=$APP_USER
Group=$APP_GROUP
WorkingDirectory=$APP_DIR
EnvironmentFile=/etc/wired.env
ExecStart=$NODE server.js
Restart=on-failure
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

# 3. Caddy: https with an automatic certificate
if ! command -v caddy >/dev/null; then
  if command -v apt-get >/dev/null; then
    # Debian/Ubuntu ship an old Caddy (no IP certificates): use Caddy's own repository
    apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gpg
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
    chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  fi
  pkg_install caddy
fi
if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then
  ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null && echo "· ufw      80, 443 open"
fi
[[ -f /etc/caddy/Caddyfile && ! -f /etc/caddy/Caddyfile.before-wired ]] && cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-wired
"$APP_DIR/deploy/sync-maintenance.sh"   # the maintenance page, and the proxy part the site imports
if [[ $MODE == domain ]]; then
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	import /etc/caddy/wired-proxy.caddy
}
EOF
else
# Caddy would self-sign an IP by default: ask Let's Encrypt explicitly, with the shortlived profile.
# Browsers send no SNI to a bare IP, so default_sni tells Caddy which certificate to present.
cat > /etc/caddy/Caddyfile <<EOF
{
	default_sni $DOMAIN
}

$DOMAIN {
	tls {
		issuer acme {
			profile shortlived
		}
	}
	import /etc/caddy/wired-proxy.caddy
}
EOF
fi
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null

# 4. go
pkill -u "$APP_USER" -f "^node server.js$" 2>/dev/null || true  # a copy started by hand would hold port 3000
sleep 1
systemctl daemon-reload
if [[ $MODE == domain ]]; then
  systemctl enable --now wired-duckdns.timer
  systemctl start wired-duckdns.service && echo "· duckdns  updated" || echo "! duckdns update failed: check the subdomain and token"
fi
systemctl enable --now wired.service
systemctl enable caddy
systemctl restart caddy

sleep 2
systemctl is-active --quiet wired.service && echo "· wired    running" || echo "! wired failed: journalctl -u wired -n 30"
systemctl is-active --quiet caddy && echo "· caddy    running" || echo "! caddy failed: journalctl -u caddy -n 30"
echo
echo "→ https://$DOMAIN"
echo "  (the certificate can take a minute; if it fails, check that ports 80 and 443 are reachable:"
echo "   journalctl -u caddy -f)"
