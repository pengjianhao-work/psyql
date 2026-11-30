#!/usr/bin/env bash
set -euo pipefail

BASE="$HOME"
APP="$BASE/PsyQA"
SRC="$BASE/PsyQA-pull-src"
STAMP="$BASE/PsyQA-deploy.commit"
LOCK="$BASE/PsyQA-deploy.lock"
REPO="https://gh-proxy.com/https://github.com/pengjianhao-work/psyql.git"

export PATH="$HOME/.local/node/bin:$HOME/.npm-global/bin:$PATH"

mkdir -p "$BASE/logs"
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "deploy already running"
  exit 0
fi
cleanup() { rmdir "$LOCK" 2>/dev/null || true; }
trap cleanup EXIT

if [ ! -d "$SRC/.git" ]; then
  echo "[deploy] clone $(date -Is)"
  rm -rf "$SRC"
  git clone --depth 1 --branch main "$REPO" "$SRC"
else
  echo "[deploy] fetch $(date -Is)"
  git -C "$SRC" fetch --depth 1 origin main
  git -C "$SRC" reset --hard FETCH_HEAD
fi

COMMIT="$(git -C "$SRC" rev-parse HEAD)"
if [ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$COMMIT" ]; then
  echo "[deploy] unchanged $COMMIT"
  exit 0
fi

echo "[deploy] new commit $COMMIT"
cd "$SRC/PsyQA"
echo "[deploy] install backend"
npm ci --no-audit --no-fund
echo "[deploy] install client"
cd client
npm ci --no-audit --no-fund
echo "[deploy] build"
cd ..
CI=false npm run build

echo "[deploy] sync app"
rsync -a --delete "$SRC/PsyQA/dist/" "$APP/dist/"
rsync -a --delete "$SRC/PsyQA/client/build/" "$APP/client/build/"
rsync -a "$SRC/PsyQA/package.json" "$SRC/PsyQA/package-lock.json" "$APP/"
mkdir -p "$APP/deploy"
rsync -a "$SRC/deploy/ecosystem.config.js" "$APP/deploy/" 2>/dev/null || true

cd "$APP"
echo "[deploy] install runtime"
npm ci --omit=dev --no-audit --no-fund

echo "[deploy] reload"
PSYQA_APP_DIR="$APP" pm2 startOrReload "$APP/deploy/ecosystem.config.js" --env production
pm2 save

echo "[deploy] health"
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if curl -fsS http://127.0.0.1:3001/ready >/dev/null 2>&1; then
    echo "$COMMIT" > "$STAMP"
    echo "[deploy] done $(date -Is)"
    exit 0
  fi
  sleep 1
done
echo "[deploy] health check failed"
exit 1
