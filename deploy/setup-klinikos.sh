#!/usr/bin/env bash
# Connects the doctor roster to KlinikOS: the dashboard reads KlinikOS's published roster
# every 30 minutes and the bot answers "which doctor is on duty" from it.
# The token (kow_...) comes from KlinikOS: php artisan klinikos:website-connection create ...
# Run as root:  bash /opt/clinic-chatbot/deploy/setup-klinikos.sh
set -euo pipefail
cd "$(dirname "$0")/.."
touch .env
chmod 600 .env
set_var() { sed -i "/^$1=/d" .env; echo "$1=$2" >> .env; }

read -rp "KlinikOS address [https://klinikosjhr.app]: " url
url="${url:-https://klinikosjhr.app}"
url="${url%/}"
[[ "$url" =~ ^https://[A-Za-z0-9.-]+$ ]] || { echo "\"$url\" is not an https address. Run the script again and press Enter at this question."; exit 1; }
read -rsp "KlinikOS roster token (starts with kow_, hidden): " token; echo
token="$(printf '%s' "$token" | tr -d '[:space:]')"
[[ "$token" =~ ^kow_[A-Za-z0-9]{20,}$ ]] || { echo "A KlinikOS roster token starts with kow_. Run the script again and paste only the token."; exit 1; }

code="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" "$url/api/public/v1/website-roster" || true)"
case "$code" in
  200) echo "KlinikOS accepted the token." ;;
  401) echo "KlinikOS refused this token (wrong or revoked). Nothing was saved."; exit 1 ;;
  *) echo "KlinikOS answered $code. Check the address and try again. Nothing was saved."; exit 1 ;;
esac

set_var KLINIKOS_URL "$url"
set_var KLINIKOS_ROSTER_TOKEN "$token"

bash deploy/setup-docker.sh >/dev/null
echo "Done. Open Jadual doktor on the dashboard: it shows 'Disambung ke KlinikOS'."
