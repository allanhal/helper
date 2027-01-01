#!/usr/bin/env bash
set -euo pipefail

# Deploys the Meeting Helper landing page to the homelab, modeled on the
# allanhal/profile deploy script. The deploy target comes from the untracked
# .env (DEPLOY_HOST=...), an argument, or the "server" ssh alias -- never
# hardcoded in the repo.
if [[ -z "${DEPLOY_HOST:-}" && -f "$(dirname "$0")/.env" ]]; then
  DEPLOY_HOST="$(sed -n 's/^DEPLOY_HOST=//p' "$(dirname "$0")/.env" | tail -1)"
fi
host="${1:-${DEPLOY_HOST:-server}}"
cd "$(dirname "$0")"
revision="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
if [[ -n "$(git status --porcelain 2>/dev/null)" ]]; then
  revision="${revision}-dirty"
fi

echo "Deploying landing page (rev ${revision}) to ${host}:~/helper"

COPYFILE_DISABLE=1 tar --no-xattrs -czf - \
  --exclude='.DS_Store' --exclude='._*' --exclude='.env' \
  package.json pnpm-lock.yaml pnpm-workspace.yaml \
  next.config.ts tsconfig.json postcss.config.mjs eslint.config.mjs \
  Dockerfile .dockerignore compose.yaml .env.example \
  src public |
  ssh -o BatchMode=yes "$host" 'mkdir -p ~/helper && tar xzf - -C ~/helper'

# The homelab keeps its own .env (PORT, TUNNEL_TOKEN); never overwritten here.
ssh -o BatchMode=yes "$host" 'set -e; cd ~/helper; docker compose up -d --build web'
ssh -o BatchMode=yes "$host" 'set -e; cd ~/helper; if grep -q "^TUNNEL_TOKEN=.." .env 2>/dev/null; then docker compose --profile tunnel up -d tunnel; else echo "No TUNNEL_TOKEN in ~/helper/.env; skipping tunnel (see landing/README.md)."; fi'
ssh -o BatchMode=yes "$host" 'set -e; cd ~/helper; port=$(sed -n "s/^PORT=//p" .env 2>/dev/null || true); port=${port:-3085}; for i in $(seq 1 60); do if wget -qO- "http://127.0.0.1:$port/" >/dev/null; then exit 0; fi; sleep 1; done; exit 1'

echo "Deployed: http://$(echo "$host" | sed 's/.*@//'):$(ssh -o BatchMode=yes "$host" 'sed -n "s/^PORT=//p" ~/helper/.env 2>/dev/null || echo 3085')/"