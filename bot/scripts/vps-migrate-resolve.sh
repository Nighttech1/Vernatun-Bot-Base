#!/usr/bin/env bash
set -euo pipefail
set -a
# shellcheck source=/dev/null
source "$HOME/Vernatun bot/vernatoon-db/.env"
set +a
export DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@127.0.0.1:5432/${POSTGRES_DB}?sslmode=disable"
exec docker run --rm --network host \
  -e DATABASE_URL \
  -v "$HOME/vernatun-migrate:/app" \
  -w /app \
  node:22-bookworm \
  bash -lc "npx --yes prisma@5.22.0 migrate resolve --schema=prisma/schema.prisma --applied 20260402190000_init"
