#!/usr/bin/env bash
# Turns on staff e-mails: each WhatsApp chat that needs staff is e-mailed to the clinic.
# Uses a Gmail account and its app password (Google Account > Security > App passwords).
# Run as root:  bash /opt/clinic-chatbot/deploy/setup-email.sh
set -euo pipefail
cd "$(dirname "$0")/.."
touch .env
chmod 600 .env
set_var() { sed -i "/^$1=/d" .env; echo "$1=$2" >> .env; }

is_email() { [[ "$1" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; }

read -rp "Gmail that sends the e-mails [teratai.medik@gmail.com]: " user
user="${user:-teratai.medik@gmail.com}"
is_email "$user" || { echo "\"$user\" is not an e-mail address. Run the script again and press Enter at this question."; exit 1; }
read -rsp "App password for $user (16 letters, hidden): " pass; echo
pass="$(printf '%s' "$pass" | tr -d '[:space:]')"
[[ "$pass" =~ ^[A-Za-z]{16}$ ]] || { echo "An app password is 16 letters. Run the script again and paste only the app password."; exit 1; }
read -rp "Send the e-mails to [teratai.medik@gmail.com]: " to
to="${to:-teratai.medik@gmail.com}"
is_email "$to" || { echo "\"$to\" is not an e-mail address. Run the script again and press Enter at this question."; exit 1; }

set_var SMTP_USER "$user"
set_var SMTP_PASS "$pass"
set_var ALERT_EMAIL "$to"

bash deploy/setup-docker.sh >/dev/null
sleep 3
docker compose logs --tail 30 whatsapp | grep -m1 "Staff e-mails" || true
echo "Done. New chats that need staff will be e-mailed to $to."
