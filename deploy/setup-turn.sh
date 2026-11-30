#!/usr/bin/env bash
# WIRED — voice relay (STUN + TURN with coturn), so calls work between two different networks.
#
# usage:  sudo ./deploy/setup-turn.sh
#
# Before (or after) running: open these ports — on the router (forward to this PC) at home,
# in the provider's firewall on a VPS (ufw is handled here):
#   3478          TCP + UDP   (STUN / TURN)
#   49160-49200   UDP         (the relayed audio)
set -euo pipefail

pkg_install() {
  if command -v pacman >/dev/null; then pacman -S --needed --noconfirm "$@"
  elif command -v apt-get >/dev/null; then apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
  elif command -v dnf >/dev/null; then dnf install -y "$@"
  else echo "no known package manager: install $* by hand" >&2; exit 1; fi
}
[[ $EUID -eq 0 ]] || { echo "run it with sudo" >&2; exit 1; }

PUBLIC_IP="$(curl -4 -fsS --max-time 10 https://api.ipify.org)"
LOCAL_IP="$(ip -4 route get 1.1.1.1 | grep -oP 'src \K[0-9.]+')"
[[ "$PUBLIC_IP" =~ ^[0-9]+(\.[0-9]+){3}$ && "$LOCAL_IP" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || { echo "could not find the public/local IP" >&2; exit 1; }
echo "· public $PUBLIC_IP · local $LOCAL_IP"

command -v turnserver >/dev/null || pkg_install coturn
# Debian's coturn package starts its own instance on 3478: keep only ours
systemctl disable --now coturn.service 2>/dev/null || true
TURN_BIN="$(command -v turnserver)"

# behind NAT (home) coturn must announce the public IP; on a VPS the public IP is on the interface
if [[ "$PUBLIC_IP" == "$LOCAL_IP" ]]; then
  EXTERNAL_LINE=""
  # no LAN to reach: refuse relaying into any private range
  LAN_DENY="denied-peer-ip=192.168.0.0-192.168.255.255"
else
  EXTERNAL_LINE="external-ip=$PUBLIC_IP/$LOCAL_IP"
  LAN_DENY=""
fi

# a shared secret between coturn and wired (wired signs short-lived credentials with it)
if [[ -f /etc/wired-turn.conf ]] && grep -q '^static-auth-secret=' /etc/wired-turn.conf; then
  SECRET="$(grep '^static-auth-secret=' /etc/wired-turn.conf | cut -d= -f2)"
else
  SECRET="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
fi

install -m 600 /dev/null /etc/wired-turn.conf
cat > /etc/wired-turn.conf <<EOF
listening-port=3478
listening-ip=$LOCAL_IP
relay-ip=$LOCAL_IP
$EXTERNAL_LINE
min-port=49160
max-port=49200
fingerprint
use-auth-secret
static-auth-secret=$SECRET
realm=wired
no-tls
no-dtls
no-cli
no-multicast-peers
no-loopback-peers
# never relay into other private networks (your own LAN, 192.168.x, stays reachable)
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
$LAN_DENY
log-file=stdout
simple-log
pidfile=/run/wired-turn/turnserver.pid
userdb=/var/lib/wired-turn/turndb
EOF

cat > /etc/systemd/system/wired-turn.service <<EOF
[Unit]
Description=WIRED voice relay (coturn)
After=network-online.target
Wants=network-online.target

[Service]
DynamicUser=yes
RuntimeDirectory=wired-turn
StateDirectory=wired-turn
LoadCredential=conf:/etc/wired-turn.conf
ExecStart=$TURN_BIN -c \${CREDENTIALS_DIRECTORY}/conf
Restart=on-failure

[Install]
WantedBy=multi-user.target
EOF

# tell wired where the relay is and how to sign for it
touch /etc/wired.env
sed -i '/^TURN_SECRET=/d; /^TURN_URLS=/d' /etc/wired.env
{
  echo "TURN_SECRET=$SECRET"
  echo "TURN_URLS=stun:$PUBLIC_IP:3478,turn:$PUBLIC_IP:3478?transport=udp,turn:$PUBLIC_IP:3478?transport=tcp"
} >> /etc/wired.env

systemctl daemon-reload
systemctl enable --now wired-turn.service
systemctl restart wired-turn.service
systemctl restart wired.service
sleep 1
systemctl is-active --quiet wired-turn && echo "· relay    running" || echo "! relay failed: journalctl -u wired-turn -n 30"
systemctl is-active --quiet wired && echo "· wired    restarted" || echo "! wired failed: journalctl -u wired -n 30"
if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then
  ufw allow 3478 >/dev/null && ufw allow 49160:49200/udp >/dev/null && echo "· ufw      3478, 49160-49200/udp open"
fi
echo
if [[ "$PUBLIC_IP" == "$LOCAL_IP" ]]; then
  echo "→ make sure the provider's firewall lets in 3478 TCP+UDP and 49160-49200 UDP"
else
  echo "→ now forward on the router (or the provider's firewall), to $LOCAL_IP:"
  echo "    3478 TCP+UDP   and   49160-49200 UDP"
  echo "  (if your public IP changes, run this script again)"
fi
