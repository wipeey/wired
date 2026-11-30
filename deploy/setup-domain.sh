#!/usr/bin/env bash
# WIRED — serve the chat on your own domain name (any registrar), with an automatic https certificate.
# The server's bare IP keeps working as a redirect to the domain, so old links don't break.
#
# usage:  sudo ./deploy/setup-domain.sh <domain>            e.g. wired.example.com
#         sudo ./deploy/setup-domain.sh <domain> --force    skip the DNS check
#
# Before running:
#   1. at your registrar, create an A record:  <domain> → this server's public IPv4
#      (and an AAAA record → its IPv6, or none at all: a wrong AAAA breaks the certificate)
#   2. wait until it resolves (a few minutes, sometimes more): getent ahostsv4 <domain>
#   3. setup-https.sh has been run once (it installs Caddy and the wired service)
set -euo pipefail

DOMAIN="${1:-}"
FORCE="${2:-}"
DOMAIN="${DOMAIN,,}"; DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"
if [[ ! "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]]; then
  echo "usage: sudo $0 <domain> [--force]" >&2
  exit 1
fi
[[ $EUID -eq 0 ]] || { echo "run it with sudo" >&2; exit 1; }
command -v caddy >/dev/null || { echo "Caddy is missing: run sudo ./deploy/setup-https.sh first" >&2; exit 1; }

PUBLIC_IP="$(curl -4 -fsS --max-time 10 https://api.ipify.org)"
[[ "$PUBLIC_IP" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || { echo "could not find the public IP" >&2; exit 1; }
echo "· domain   $DOMAIN"
echo "· server   $PUBLIC_IP"

# 1. the domain must point here, or Let's Encrypt fails (and too many failures get rate-limited)
RESOLVED="$(getent ahostsv4 "$DOMAIN" | awk '{print $1}' | sort -u | tr '\n' ' ')"
if [[ " $RESOLVED " != *" $PUBLIC_IP "* ]]; then
  echo "! $DOMAIN resolves to: ${RESOLVED:-nothing}" >&2
  echo "  it must have an A record → $PUBLIC_IP (wait for DNS, or pass --force)" >&2
  [[ "$FORCE" == --force ]] || exit 1
fi

# 2. Caddy: the domain serves the chat, the bare IP redirects to it
[[ -f /etc/caddy/Caddyfile && ! -f /etc/caddy/Caddyfile.before-wired ]] && cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-wired
cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak 2>/dev/null || true
cat > /etc/caddy/Caddyfile <<EOF
{
	# browsers send no SNI to a bare IP: tell Caddy which certificate to present then
	default_sni $PUBLIC_IP
}

$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:3000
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

# 3. a DuckDNS updater from setup-https.sh would be pointless now (but harmless): turn it off
if systemctl is-enabled --quiet wired-duckdns.timer 2>/dev/null; then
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
