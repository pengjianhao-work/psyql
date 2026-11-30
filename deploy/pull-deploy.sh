#!/usr/bin/env bash
set -euo pipefail

BASE="$HOME"
APP="$BASE/PsyQA"
STAGE="$BASE/PsyQA-deploy-src"
ARCHIVE="$BASE/psyqa-main.tar.gz"
STAMP="$BASE/PsyQA-deploy.sha"
LOCK="$BASE/PsyQA-deploy.lock"
URL="https://gh-proxy.com/https://github.com/pengjianhao-work/psyql/archive/refs/heads/main.tar.gz"

export PATH="$HOME/.local/node/bin:$HOME/.npm-global/bin:$PATH"

mkdir -p "$BASE/logs"
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "deploy already running"
  exit 0
fi
cleanup() { rmdir "$LOCK" 2>/dev/null || true; }
trap cleanup EXIT

echo "[deploy] download $(date -Is)"
curl -fL --retry 3 -o "$ARCHIVE.tmp" "$URL"
SUM="$(sha256sum "$ARCHIVE.tmp" | awk '{print $1}')"
if [ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$SUM" ]; then
  echo "[deploy] unchanged $SUM"
  rm -f "$ARCHIVE.tmp"
  exit 0
fi

echo "[deploy] new archive $SUM"
mv "$ARCHIVE.tmp" "$ARCHIVE"
rm -rf "$STAGE"
mkdir -p "$STAGE"
tar -xzf "$ARCHIVE" -C "$STAGE" --strip-components=1

cd "$STAGE/PsyQA"
echo "[deploy] install backend"
npm ci --no-audit --no-fund
echo "[deploy] install client"
cd client
npm ci --no-audit --no-fund
echo "[deploy] build"
cd ..
CI=false npm run build

echo "[deploy] sync app"
rsync -a --delete "$STAGE/PsyQA/dist/" "$APP/dist/"
rsync -a --delete "$STAGE/PsyQA/client/build/" "$APP/client/build/"
rsync -a "$STAGE/PsyQA/package.json" "$STAGE/PsyQA/package-lock.json" "$APP/"
mkdir -p "$APP/deploy"
rsync -a "$STAGE/deploy/ecosystem.config.js" "$APP/deploy/" 2>/dev/null || true

cd "$APP"
echo "[deploy] install runtime"
npm ci --omit=dev --no-audit --no-fund

echo "[deploy] reload"
PSYQA_APP_DIR="$APP" pm2 startOrReload "$APP/deploy/ecosystem.config.js" --env production
pm2 save

echo "[deploy] health"
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if curl -fsS http://127.0.0.1:3001/ready >/dev/null 2>&1; then
    echo "$SUM" > "$STAMP"
    echo "[deploy] done $(date -Is)"
    exit 0
  fi
  sleep 1
done
echo "[deploy] health check failed"
exit 1
