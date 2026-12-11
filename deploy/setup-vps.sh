#!/usr/bin/env bash
# Installs or updates the dashboard on an Ubuntu/Debian VPS, as a systemd service.
# Run as root on the VPS:  bash setup-vps.sh [branch]
# The dashboard listens on 127.0.0.1 only. Open it through an SSH tunnel:
#   ssh -L 3001:127.0.0.1:3001 root@<vps>   then browse http://localhost:3001
set -euo pipefail

BRANCH="${1:-claude/magical-mccarthy-tac0g1}"
APP_DIR=/opt/clinic-chatbot
APP_USER=klinikbot
PORT="${PORT:-3001}"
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
if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/"; then
  echo "Dashboard is running. On your computer run:"
  echo "  ssh -L $PORT:127.0.0.1:$PORT root@<this server>"
  echo "then open http://localhost:$PORT"
else
  echo "Dashboard did not start. Check: journalctl -u clinic-dashboard -n 50"
  exit 1
fi
