#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$HOME/PsyQA"
echo "== PsyQA server setup =="
echo "APP_DIR=$APP_DIR"

for bin in node npm pm2 nginx rsync git; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "MISSING: $bin"
  else
    echo "OK: $bin -> $(command -v "$bin")"
  fi
done

mkdir -p "$APP_DIR" "$APP_DIR/server/data" "$APP_DIR/backups" "$APP_DIR/logs" "$APP_DIR/deploy"

KEY="$HOME/.ssh/psyqa_deploy"
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
if [ ! -f "$KEY" ]; then
  ssh-keygen -t ed25519 -f "$KEY" -N "" -C "psyqa-github-actions"
fi
chmod 600 "$KEY"
chmod 644 "$KEY.pub"

touch "$HOME/.ssh/authorized_keys"
chmod 600 "$HOME/.ssh/authorized_keys"
if ! grep -qF "$(cat "$KEY.pub")" "$HOME/.ssh/authorized_keys"; then
  cat "$KEY.pub" >> "$HOME/.ssh/authorized_keys"
  echo "Deploy public key added to authorized_keys."
else
  echo "Deploy public key already authorized."
fi

if [ ! -f "$APP_DIR/.env" ]; then
  echo
  echo "WARNING: $APP_DIR/.env is missing."
  echo "Copy deploy/.env.production.example and fill AUTH_SECRET / CORS_ORIGIN / LLM key."
fi

echo
echo "Public key for GitHub Actions:"
cat "$KEY.pub"
echo
echo "Private key file (keep secret): $KEY"
echo "Next: add server public key as a read-only deploy key, and put the private key into GitHub Secrets as SSH_KEY."
