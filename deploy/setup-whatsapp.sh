#!/usr/bin/env bash
# Stores the WhatsApp and Claude keys in .env and starts the WhatsApp bot next to the dashboard.
# Run as root:  bash /opt/clinic-chatbot/deploy/setup-whatsapp.sh
# Each key is typed in hidden; press Enter to keep the value already stored.
set -euo pipefail
cd "$(dirname "$0")/.."
touch .env
chmod 600 .env
set_var() { sed -i "/^$1=/d" .env; echo "$1=$2" >> .env; }

ask() { # name, prompt, hidden
  local value
  if [ "$3" = hidden ]; then read -rsp "$2: " value; echo; else read -rp "$2: " value; fi
  value="$(printf '%s' "$value" | tr -d '[:space:]')"
  if [ -n "$value" ]; then set_var "$1" "$value"
  elif ! grep -q "^$1=." .env; then echo "  $1 is needed. Run the script again when you have it."; exit 1; fi
}

ask ANTHROPIC_API_KEY "Claude API key (sk-ant-...)" hidden
ask WHATSAPP_PHONE_NUMBER_ID "WhatsApp Phone number ID (digits)" shown
ask WHATSAPP_TOKEN "WhatsApp access token (EAA...)" hidden
ask WHATSAPP_APP_SECRET "Meta App secret" hidden
grep -q '^WHATSAPP_VERIFY_TOKEN=.' .env || set_var WHATSAPP_VERIFY_TOKEN "$(openssl rand -hex 16)"
set_var COMPOSE_PROFILES whatsapp

bash deploy/setup-docker.sh >/dev/null
docker compose ps --format '{{.Service}}: {{.State}}'

host=$(grep '^DASHBOARD_HOST=' .env | cut -d= -f2-)
echo
echo "Put these in Meta's WhatsApp > Configuration > Webhook:"
echo "  Callback URL: https://$host/whatsapp/webhook"
echo "  Verify token: $(grep '^WHATSAPP_VERIFY_TOKEN=' .env | cut -d= -f2-)"
echo "Then subscribe to the 'messages' field."
