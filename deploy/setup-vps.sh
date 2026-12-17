#!/usr/bin/env bash
# Installs or updates the dashboard on an Ubuntu/Debian VPS, as a systemd service.
# Run as root on the VPS:  DOMAIN=dashboard.example.com bash setup-vps.sh [branch]
# With DOMAIN (a name whose DNS A record points at this VPS), the dashboard is served
# at https://DOMAIN behind a password, through nginx or Caddy with a free certificate.
# Without DOMAIN it listens on 127.0.0.1 only; open it through an SSH tunnel:
#   ssh -L 3001:127.0.0.1:3001 root@<vps>   then browse http://localhost:3001
set -euo pipefail

BRANCH="${1:-claude/magical-mccarthy-tac0g1}"
APP_DIR=/opt/clinic-chatbot
APP_USER=klinikbot
PORT="${PORT:-3001}"
DOMAIN="${DOMAIN:-}"
REPO=https://github.com/noesis-ohms/clinic-chatbot.git

[ "$(id -u)" -eq 0 ] || { echo "Run as root."; exit 1; }

# Node 24 or newer runs the TypeScript files directly.
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  echo "Installing Node 24..."
  apt-get update -y
  apt-get install -y ca-certificates curl git
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi
command -v git >/dev/null || apt-get install -y git

id "$APP_USER" >/dev/null 2>&1 || useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"

# The repository is private: git asks for your GitHub username and a personal access token.
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch origin "$BRANCH"
  git -C "$APP_DIR" checkout -B "$BRANCH" "origin/$BRANCH"
else
  git clone --branch "$BRANCH" "$REPO" "$APP_DIR"
fi
cd "$APP_DIR"
npm ci --omit=dev

# The chat log holds patients' messages: only the service user can read it.
install -d -m 700 -o "$APP_USER" -g "$APP_USER" "$APP_DIR/data"
if [ ! -f .env ]; then
  printf 'HOST=127.0.0.1\nPORT=%s\n# ANTHROPIC_API_KEY=\n' "$PORT" > .env
fi
# A public address needs a password: the chat log holds patients' messages.
if [ -n "$DOMAIN" ] && ! grep -q '^DASHBOARD_PASSWORD=.' .env; then
  sed -i '/^DASHBOARD_PASSWORD=/d' .env
  echo "DASHBOARD_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=')" >> .env
fi
chown root:"$APP_USER" .env
chmod 640 .env

if ss -ltn "sport = :$PORT" | grep -q LISTEN && ! systemctl is-active --quiet clinic-dashboard; then
  echo "Port $PORT is already used by another program. Run again with another port: PORT=3011 bash setup-vps.sh"
  exit 1
fi

sed -e "s#@NODE@#$(command -v node)#" -e "s#@DIR@#$APP_DIR#g" -e "s#@USER@#$APP_USER#" \
  deploy/clinic-dashboard.service > /etc/systemd/system/clinic-dashboard.service
systemctl daemon-reload
systemctl enable clinic-dashboard
systemctl restart clinic-dashboard

sleep 2
if ! curl -sS -o /dev/null "http://127.0.0.1:$PORT/"; then
  echo "Dashboard did not start. Check: journalctl -u clinic-dashboard -n 50"
  exit 1
fi

if [ -z "$DOMAIN" ]; then
  echo "Dashboard is running. On your computer run:"
  echo "  ssh -L $PORT:127.0.0.1:$PORT root@<this server>"
  echo "then open http://localhost:$PORT"
  exit 0
fi

# Serve https://DOMAIN through the web server this VPS already uses, or Caddy if none.
if systemctl is-active --quiet nginx; then
  cat > /etc/nginx/sites-available/clinic-dashboard <<NGINX
server {
    listen 80;
    server_name $DOMAIN;
    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_set_header Host \$host;
    }
}
NGINX
  ln -sf /etc/nginx/sites-available/clinic-dashboard /etc/nginx/sites-enabled/clinic-dashboard
  nginx -t
  systemctl reload nginx
  command -v certbot >/dev/null || apt-get install -y certbot python3-certbot-nginx
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect
elif ss -ltn "sport = :80" | grep -q LISTEN && ! systemctl is-active --quiet caddy; then
  echo "Another web server (not nginx or Caddy) is using port 80. Point it at http://127.0.0.1:$PORT for $DOMAIN."
  exit 1
else
  command -v caddy >/dev/null || apt-get install -y caddy
  touch /etc/caddy/Caddyfile
  if ! grep -q "^$DOMAIN {" /etc/caddy/Caddyfile; then
    printf '\n%s {\n    reverse_proxy 127.0.0.1:%s\n}\n' "$DOMAIN" "$PORT" >> /etc/caddy/Caddyfile
  fi
  systemctl enable caddy
  systemctl reload caddy || systemctl restart caddy
fi

echo
echo "Dashboard: https://$DOMAIN"
echo "Password:  $(grep '^DASHBOARD_PASSWORD=' .env | cut -d= -f2-)"
echo "(any user name; the password is kept in $APP_DIR/.env)"
