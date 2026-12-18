#!/usr/bin/env bash
# Turns on appointment booking through Fatih for the WhatsApp bot.
# Run as root:  bash /opt/clinic-chatbot/deploy/setup-fatih.sh
# It makes a secret token (once) and shows it: put the same value in Fatih's CHATBOT_API_TOKEN.
set -euo pipefail
cd "$(dirname "$0")/.."
touch .env
chmod 600 .env
set_var() { sed -i "/^$1=/d" .env; echo "$1=$2" >> .env; }

grep -q '^FATIH_URL=.' .env || set_var FATIH_URL "https://fatihclinic.app"
grep -q '^FATIH_TOKEN=.' .env || set_var FATIH_TOKEN "$(openssl rand -hex 32)"
current=$(grep '^FATIH_BRANCH_ID=' .env | cut -d= -f2- || true)
read -rp "Klinik Teratai's branch number in Fatih${current:+ (Enter keeps $current)}: " branch
branch="$(printf '%s' "$branch" | tr -d '[:space:]')"
if [ -n "$branch" ]; then
  case "$branch" in *[!0-9]*) echo "  The branch number is digits only."; exit 1;; esac
  set_var FATIH_BRANCH_ID "$branch"
elif [ -z "$current" ]; then echo "  The branch number is needed."; exit 1; fi

bash deploy/setup-docker.sh >/dev/null
sleep 3
docker compose logs --tail 5 whatsapp | grep -i "booking" || true
echo
host=$(grep '^DASHBOARD_HOST=' .env | cut -d= -f2-)
echo "In Laravel Cloud (Fatih) > Environment, add these two lines, then deploy Fatih:"
echo "  CHATBOT_API_TOKEN=$(grep '^FATIH_TOKEN=' .env | cut -d= -f2-)"
echo "  CHATBOT_NOTIFY_URL=https://$host/whatsapp/fatih/appointment"
