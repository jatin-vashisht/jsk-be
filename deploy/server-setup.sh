#!/usr/bin/env bash
# One-time preparation of a fresh Ubuntu 24.04 EC2 (DEC-19): a 2 GB swap file first (a 1 GB t3.micro can run out
# of memory while installing or building), then Node 22, PM2, Redis, nginx, certbot and the app folder.
# Run as the ubuntu user: bash server-setup.sh
set -euo pipefail

if ! swapon --show | grep -q /swapfile; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi
# Use the swap only when memory is really short.
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-jsk-swap.conf >/dev/null
sudo sysctl -q -p /etc/sysctl.d/99-jsk-swap.conf

export DEBIAN_FRONTEND=noninteractive
sudo apt-get update -y
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs redis-server nginx certbot python3-certbot-nginx git
sudo systemctl enable --now redis-server nginx

# The lock file is written by npm 11; Node 22 comes with npm 10, whose `npm ci` refuses it.
sudo npm install -g npm@11 pm2
sudo pm2 startup systemd -u "$USER" --hp "$HOME" >/dev/null

sudo mkdir -p /opt/jsk-be
sudo chown "$USER:$USER" /opt/jsk-be
echo "Ready: Node $(node -v), npm $(npm -v), PM2 $(pm2 -v), $(redis-server --version | cut -d' ' -f1-3), nginx. Next: deploy/README.md step 2 (clone)."
