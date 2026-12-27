#!/usr/bin/env bash
# One-time preparation of a fresh EC2 (Ubuntu 24.04 or Amazon Linux 2023): Node 22, PM2, Redis, nginx, certbot,
# the app folder and a 2 GB swap file. Run as a sudo-capable user: bash server-setup.sh
set -euo pipefail

if command -v apt-get >/dev/null; then
  sudo apt-get update -y
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs redis-server nginx certbot python3-certbot-nginx git
  sudo systemctl enable --now redis-server nginx
else
  curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
  sudo dnf install -y nodejs redis6 nginx certbot python3-certbot-nginx git
  sudo systemctl enable --now redis6 nginx
fi
sudo npm install -g pm2

# Swap: npm install and the build need headroom on a 2 GB machine.
if ! swapon --show | grep -q swapfile; then
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi

sudo mkdir -p /opt/jsk-be && sudo chown "$USER" /opt/jsk-be
pm2 startup systemd -u "$USER" --hp "$HOME" | tail -1 | sudo bash || true
echo "Ready: Node $(node -v), Redis, nginx, PM2. Next: deploy/README.md step 3."
