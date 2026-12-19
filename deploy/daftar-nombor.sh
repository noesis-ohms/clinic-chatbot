#!/usr/bin/env bash
# Registers a clinic's WhatsApp number with the Cloud API (status "Pending" -> "Connected"),
# and subscribes its WhatsApp Business Account to this app so messages reach the bot.
# Run as root:  bash /opt/clinic-chatbot/deploy/daftar-nombor.sh
# Uses WHATSAPP_TOKEN from .env. The PIN is typed hidden and is not stored.
set -euo pipefail
cd "$(dirname "$0")/.."
token=$(grep '^WHATSAPP_TOKEN=' .env | cut -d= -f2- || true)
ver=$(grep '^WHATSAPP_API_VERSION=' .env | cut -d= -f2- || true); ver=${ver:-v23.0}
[ -n "$token" ] || { echo "WHATSAPP_TOKEN tiada dalam .env. Jalankan deploy/setup-whatsapp.sh dahulu."; exit 1; }
api="https://graph.facebook.com/$ver"
auth="Authorization: Bearer $token"

read -rp "Phone number ID nombor klinik (dari WhatsApp > API Setup): " phone
phone=$(printf '%s' "$phone" | tr -cd '0-9')
[ -n "$phone" ] || { echo "Phone number ID diperlukan."; exit 1; }
read -rsp "PIN 6 digit (pilih baru, atau PIN two-step yang sudah ada): " pin; echo
[[ "$pin" =~ ^[0-9]{6}$ ]] || { echo "PIN mesti 6 digit."; exit 1; }

echo; echo "1. Daftar nombor..."
curl -sS -X POST "$api/$phone/register" -H "$auth" -H "Content-Type: application/json" \
  -d "{\"messaging_product\":\"whatsapp\",\"pin\":\"$pin\"}"; echo

read -rp "WhatsApp Business Account ID (Enter untuk langkau): " waba
waba=$(printf '%s' "$waba" | tr -cd '0-9')
if [ -n "$waba" ]; then
  echo "2. Sambung akaun ke app chatbot..."
  curl -sS -X POST "$api/$waba/subscribed_apps" -H "$auth"; echo
fi

echo "3. Status sekarang:"
curl -sS "$api/$phone?fields=display_phone_number,verified_name,status,name_status,quality_rating" -H "$auth"; echo
echo
echo "Jika berjaya, simpan Phone number ID ini di dashboard: Cawangan > Teratai > Edit."
