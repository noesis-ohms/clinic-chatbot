#!/usr/bin/env bash
# Starts (or updates) the dashboard on a VPS that runs Traefik in Docker.
# Run as root inside the cloned repository:  bash deploy/setup-docker.sh
# Optional: DASHBOARD_HOST=name.example.com to use a host other than the one Traefik already serves.
set -euo pipefail
cd "$(dirname "$0")/.."

traefik=$(docker ps --format '{{.Names}}' | grep -m1 -i traefik || true)
[ -n "$traefik" ] || { echo "No running Traefik container found."; exit 1; }

# The network Traefik is on: prefer one named after it.
networks=$(docker inspect "$traefik" --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}')
network=$(printf '%s\n' $networks | grep -m1 -i traefik || printf '%s\n' $networks | head -1)

# The host name given, else the one set before (so an update keeps a domain you moved to),
# else the one Traefik already has a certificate for.
[ -n "${DASHBOARD_HOST:-}" ] || DASHBOARD_HOST=$(grep -m1 '^DASHBOARD_HOST=' .env 2>/dev/null | cut -d= -f2- || true)
host="${DASHBOARD_HOST:-$(docker ps -q | xargs docker inspect --format '{{range $k,$v := .Config.Labels}}{{$v}} {{end}}' \
  | grep -o 'Host(`[^`]*`)' | grep -v '\${' | head -1 | sed 's/Host(`\(.*\)`)/\1/')}"
[ -n "$host" ] || { echo "Could not find a host name. Run again with DASHBOARD_HOST=your.domain"; exit 1; }

touch .env
chmod 600 .env
set_var() { sed -i "/^$1=/d" .env; echo "$1=$2" >> .env; }
# A Traefik on the host's network reaches the dashboard on its own network; otherwise the dashboard joins Traefik's.
if [ -z "$network" ] || [ "$network" = host ]; then
  sed -i '/^TRAEFIK_NETWORK=/d' .env
  set_var COMPOSE_FILE docker-compose.yml
else
  set_var TRAEFIK_NETWORK "$network"
  set_var COMPOSE_FILE docker-compose.yml:deploy/traefik-network.yml
fi
set_var DASHBOARD_HOST "$host"
# The chat log holds patients' messages, so the dashboard always asks for a password.
grep -q '^DASHBOARD_PASSWORD=.' .env || set_var DASHBOARD_PASSWORD "$(openssl rand -base64 18 | tr -d '/+=')"
# Lets the dashboard read and answer WhatsApp chats through the bot (Peti masuk).
grep -q '^INBOX_TOKEN=.' .env || set_var INBOX_TOKEN "$(openssl rand -hex 32)"

docker compose up -d --build

echo
echo "Dashboard: https://$host/dashboard/"
echo "Password:  $(grep '^DASHBOARD_PASSWORD=' .env | cut -d= -f2-)"
echo "(any user name; the first visit can take a minute while the certificate is issued)"
