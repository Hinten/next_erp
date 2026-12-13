#!/bin/sh
# Startup script of the Shopee static-egress proxy VM (#1531).
# Runbook, addresses and the reasoning: apps/shopee/EGRESS.md.
#
# Compute Engine runs it as root on EVERY boot, so it must stay idempotent: it
# installs tinyproxy once and rewrites the whole config each time, which makes
# this file the only source of truth for the proxy's behaviour.
#
# What the proxy allows, and why each line is there:
# - Allow: only the Cloud Run subnet `shopee-egress-run` (App Hosting + the
#   shopee functions reach it through Direct VPC egress), the IAP TCP range
#   (an operator's laptop CLI through `gcloud compute start-iap-tunnel`) and
#   the VM itself (the runbook's verification). The VPC firewall repeats the
#   first two; this is the second lock.
# - ConnectPort 443 + a DEFAULT-DENY host filter: the proxy opens CONNECT
#   tunnels to Shopee's BR production API host and nowhere else, so a leaked
#   internal address cannot turn it into an open relay with our IP on it.
#   TLS stays end to end: the proxy sees only `host:443`, never a path, a
#   header, a token or a body.
# - DisableViaHeader: tinyproxy adds no header to the tunnelled traffic.
set -eu

if ! command -v tinyproxy >/dev/null 2>&1; then
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tinyproxy
fi

cat > /etc/tinyproxy/filter <<'FILTER'
^openplatform\.shopee\.com\.br$
FILTER

cat > /etc/tinyproxy/tinyproxy.conf <<'CONF'
User tinyproxy
Group tinyproxy
Port 3128
Timeout 600
LogFile "/var/log/tinyproxy/tinyproxy.log"
LogLevel Info
PidFile "/run/tinyproxy/tinyproxy.pid"
MaxClients 200
Allow 127.0.0.1
Allow 10.8.0.0/22
Allow 35.235.240.0/20
ConnectPort 443
DisableViaHeader Yes
Filter "/etc/tinyproxy/filter"
FilterDefaultDeny Yes
CONF

systemctl enable tinyproxy
systemctl restart tinyproxy
