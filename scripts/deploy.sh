#!/usr/bin/env bash
# Deploy the latest main to the droplet.
# Run from your Mac:  ./scripts/deploy.sh
# Runs as the `gridlearnia` user on the droplet: pull, install, build,
# apply migrations, then reload the pm2 process.
set -euo pipefail

HOST="${DEPLOY_HOST:-root@68.183.85.246}"
KEY="${DEPLOY_KEY:-$HOME/.ssh/sakwamarkdroplets}"
APP_DIR=/var/www/gridlearnia

ssh -i "$KEY" "$HOST" "sudo -u gridlearnia -H bash -lc '
  set -euo pipefail
  cd $APP_DIR
  git fetch --quiet origin main
  git reset --hard --quiet origin/main
  echo \"Deploying \$(git log --oneline -1)\"
  npm install --no-audit --no-fund --loglevel=error
  npm run build
  npx prisma migrate deploy
  pm2 startOrReload ecosystem.config.js --update-env
  pm2 save
'"

echo "Checking health..."
sleep 5
curl -fsS https://api.gridlearnia.hoodlynkinnovations.com/api/v1/health && echo
