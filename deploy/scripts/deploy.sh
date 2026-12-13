#!/usr/bin/env bash
# Mise à jour d'Eclesify sur le serveur (API + back-office + console Super Admin).
# À lancer en root :  bash /home/eclesify/app/api/deploy/scripts/deploy.sh
# (les compilations tournent avec l'utilisateur « eclesify », puis l'API est redémarrée)
set -euo pipefail

ROOT=/home/eclesify/app
# Dossiers web des domaines (compte cPanel « eclesify »)
WEB_PRO="${WEB_PRO:-/home/eclesify/public_html/pro.3virgules.online}"
WEB_SA="${WEB_SA:-/home/eclesify/public_html/sa.3virgules.online}"

if [ "$(id -un)" != "eclesify" ]; then
  exec sudo -u eclesify -H env WEB_PRO="$WEB_PRO" WEB_SA="$WEB_SA" API_URL="${API_URL:-}" bash "$0" "$@"
fi
export PATH="$ROOT/node/bin:$PATH"
API_URL="${API_URL:-https://api.3virgules.online/api/v1}"

echo "▶ API : récupération du code"
cd "$ROOT/api"
git pull --ff-only
npm ci --no-audit --no-fund
npx prisma generate
echo "▶ API : migrations de la base"
npx prisma migrate deploy
echo "▶ API : compilation"
npm run build

echo "▶ Back-office / console : récupération et compilation"
cd "$ROOT/front"
git pull --ff-only
npm ci --no-audit --no-fund
VITE_API_URL="$API_URL" npm run build
# Même application pour les deux domaines (l'espace est déduit de pro./sa.)
cp "$ROOT/api/deploy/web/.htaccess" dist/.htaccess
for web in "$WEB_PRO" "$WEB_SA"; do
  rsync -a --delete --exclude '.well-known' dist/ "$web/"
done

echo "✔ Compilations terminées. Redémarrez l'API (root) : systemctl restart eclesify-api"
