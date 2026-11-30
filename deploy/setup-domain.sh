#!/usr/bin/env bash
# WIRED — serve the chat on a domain name, with an automatic https certificate.
# A real domain (not a bare IP) also lets more YouTube videos play in the jam: YouTube refuses
# many embeds on pages served from an IP address.
# The server's bare IP keeps working as a redirect to the domain, so old links don't break.
#
# usage:
#   free domain (DuckDNS — log in at https://www.duckdns.org, create a subdomain, copy the token):
#     sudo ./deploy/setup-domain.sh <name>.duckdns.org <duckdns-token>
#   your own domain (any registrar; first create an A record <domain> → this server's IPv4,
#   and no AAAA record unless it points to this server's IPv6):
#     sudo ./deploy/setup-domain.sh <domain>
#   add --force at the end to skip the DNS check.
#
# setup-https.sh must have been run once before (it installs Caddy and the wired service).
set -euo pipefail

DOMAIN="${1:-}"; shift || true
TOKEN=""; FORCE=""
for a in "$@"; do
  if [[ "$a" == --force ]]; then FORCE=--force; else TOKEN="$a"; fi
done
DOMAIN="${DOMAIN,,}"; DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"
if [[ ! "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]]; then
  echo "usage: sudo $0 <name>.duckdns.org <duckdns-token>   or   sudo $0 <domain>   [--force]" >&2
  exit 1
fi
if [[ -n "$TOKEN" && "$DOMAIN" != *.duckdns.org ]]; then
  echo "a token only makes sense with a .duckdns.org domain" >&2
  exit 1
fi
if [[ "$DOMAIN" == *.duckdns.org && -z "$TOKEN" && ! -f /etc/wired-duckdns.env ]]; then
  echo "a DuckDNS domain needs its token: sudo $0 $DOMAIN <duckdns-token>" >&2
  exit 1
fi
[[ $EUID -eq 0 ]] || { echo "run it with sudo" >&2; exit 1; }
command -v caddy >/dev/null || { echo "Caddy is missing: run sudo ./deploy/setup-https.sh first" >&2; exit 1; }

PUBLIC_IP="$(curl -4 -fsS --max-time 10 https://api.ipify.org)"
[[ "$PUBLIC_IP" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || { echo "could not find the public IP" >&2; exit 1; }
echo "· domain   $DOMAIN"
echo "· server   $PUBLIC_IP"

# 1a. DuckDNS: point the subdomain at this server, and keep it pointed (every 5 minutes, in case the IP changes)
if [[ "$DOMAIN" == *.duckdns.org ]]; then
  SUB="${DOMAIN%.duckdns.org}"
  if [[ -n "$TOKEN" ]]; then
    install -m 600 /dev/null /etc/wired-duckdns.env
    printf 'DUCKDNS_DOMAIN=%s\nDUCKDNS_TOKEN=%s\n' "$SUB" "$TOKEN" > /etc/wired-duckdns.env
  fi
  cat > /etc/systemd/system/wired-duckdns.service <<'EOF'
[Unit]
Description=WIRED - update DuckDNS with the current public IP
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
EnvironmentFile=/etc/wired-duckdns.env
ExecStart=/bin/sh -c 'curl -fsS "https://www.duckdns.org/update?domains=${DUCKDNS_DOMAIN}&token=${DUCKDNS_TOKEN}&ip=" | grep -q OK'
EOF
  cat > /etc/systemd/system/wired-duckdns.timer <<'EOF'
[Unit]
Description=WIRED - update DuckDNS every 5 minutes

[Timer]
OnBootSec=30s
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  if ! systemctl start wired-duckdns.service; then
    echo "! DuckDNS refused the update: check the subdomain ($SUB) and the token" >&2
    exit 1
  fi
  systemctl enable --now wired-duckdns.timer >/dev/null 2>&1
  echo "· duckdns  $DOMAIN → $PUBLIC_IP"
fi

# 1b. the domain must point here, or Let's Encrypt fails (and too many failures get rate-limited)
resolved() { getent ahostsv4 "$DOMAIN" | awk '{print $1}' | sort -u | tr '\n' ' '; }
RESOLVED="$(resolved)"
for _ in $(seq 1 12); do   # a fresh record can take a moment to show up
  [[ " $RESOLVED " == *" $PUBLIC_IP "* ]] && break
  sleep 5; RESOLVED="$(resolved)"
done
if [[ " $RESOLVED " != *" $PUBLIC_IP "* ]]; then
  echo "! $DOMAIN resolves to: ${RESOLVED:-nothing}" >&2
  echo "  it must have an A record → $PUBLIC_IP (wait for DNS, or pass --force)" >&2
  [[ "$FORCE" == --force ]] || exit 1
fi

# 2. Caddy: the domain serves the chat, the bare IP redirects to it
[[ -f /etc/caddy/Caddyfile && ! -f /etc/caddy/Caddyfile.before-wired ]] && cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-wired
cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak 2>/dev/null || true
"$(dirname "$0")/sync-maintenance.sh"   # the maintenance page, and the proxy part the site imports
cat > /etc/caddy/Caddyfile <<EOF
{
	# browsers send no SNI to a bare IP: tell Caddy which certificate to present then
	default_sni $PUBLIC_IP
}

$DOMAIN {
	import /etc/caddy/wired-proxy.caddy
}

# the old address: send people to the domain
$PUBLIC_IP {
	tls {
		issuer acme {
			profile shortlived
		}
	}
	redir https://$DOMAIN{uri} permanent
}
EOF
if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
  echo "! invalid Caddyfile, previous one restored" >&2
  cp /etc/caddy/Caddyfile.bak /etc/caddy/Caddyfile
  exit 1
fi

# 3. a DuckDNS updater left from another domain would now point the wrong name: turn it off
if [[ "$DOMAIN" != *.duckdns.org ]] && systemctl is-enabled --quiet wired-duckdns.timer 2>/dev/null; then
  systemctl disable --now wired-duckdns.timer && echo "· duckdns  updater turned off"
fi

if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then
  ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null
fi
systemctl reload caddy 2>/dev/null || systemctl restart caddy

# 4. wait for the certificate
echo "· waiting for the certificate…"
for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null --max-time 5 "https://$DOMAIN/"; then
    echo
    echo "→ https://$DOMAIN"
    echo "  (https://$PUBLIC_IP now redirects there)"
    exit 0
  fi
  sleep 2
done
echo "! no valid https yet on $DOMAIN: journalctl -u caddy -n 40" >&2
echo "  (check the A record, and that TCP 80 and 443 are open in the provider's firewall)" >&2
exit 1
