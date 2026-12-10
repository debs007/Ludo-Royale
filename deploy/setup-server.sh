#!/usr/bin/env bash
# One-time provisioning for Ubuntu 22.04/24.04 (run as root). No Docker.
# Installs Node.js 20 LTS, MySQL 8, Redis 7, Nginx, PM2 and Certbot, then creates the DB user.
#   sudo DB_PASSWORD='strong-password' bash deploy/setup-server.sh
set -euo pipefail

DB_NAME=${DB_NAME:-ludo}
DB_USER=${DB_USER:-ludo}
DB_PASSWORD=${DB_PASSWORD:?Set DB_PASSWORD}
APP_USER=${APP_USER:-ludo}

apt-get update
apt-get install -y curl ca-certificates gnupg ufw nginx mysql-server redis-server certbot python3-certbot-nginx rsync git unzip

# Node.js 20 LTS
if ! command -v node >/dev/null || [[ "$(node -v)" != v2* ]]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
npm install -g pm2

# App user and directories
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash "$APP_USER"
mkdir -p /var/www/ludo/{web,admin,uploads,well-known} /var/log/ludo
chown -R "$APP_USER":"$APP_USER" /var/www/ludo /var/log/ludo

# MySQL: database + least-privilege user (unix socket + localhost only)
mysql <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASSWORD}';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, REFERENCES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'localhost';
FLUSH PRIVILEGES;
SQL
install -m 644 "$(dirname "$0")/mysql/ludo.cnf" /etc/mysql/mysql.conf.d/ludo.cnf
systemctl restart mysql

# Redis: persistence on, and NO eviction (BullMQ job data must never be evicted)
install -m 644 "$(dirname "$0")/redis/ludo-redis.conf" /etc/redis/ludo.conf
grep -q '^include /etc/redis/ludo.conf' /etc/redis/redis.conf || echo 'include /etc/redis/ludo.conf' >> /etc/redis/redis.conf
systemctl restart redis-server

# Firewall: only SSH + HTTP(S); app ports stay on localhost
ufw allow OpenSSH
ufw allow 'Nginx Full'
ufw --force enable

# PM2 on boot for the app user
env PATH="$PATH" pm2 startup systemd -u "$APP_USER" --hp "/home/$APP_USER"

echo "✓ Server provisioned. Next: clone the repo as $APP_USER, create apps/backend/.env, run deploy/deploy.sh, then certbot --nginx."
