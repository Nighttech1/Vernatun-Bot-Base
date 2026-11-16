#!/usr/bin/env bash
# Перезапуск уже собранного бота на VPS (без npm run build).
# Локально на сервере: bash scripts/vps-restart-bot.sh
# Через SSH: VERNATUN_BOT_DIR=... bash -s < vps-restart-bot.sh
set -euo pipefail
if [[ -n "${VERNATUN_BOT_DIR:-}" ]]; then
  BOT_ROOT="${VERNATUN_BOT_DIR}"
else
  BOT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
fi
cd "$BOT_ROOT"

if [[ -f /etc/systemd/system/vernatun-bot.service ]] || systemctl cat vernatun-bot.service &>/dev/null; then
  sudo systemctl restart vernatun-bot.service
  sleep 2
  echo "PID=$(systemctl show -p MainPID --value vernatun-bot.service)"
  systemctl --no-pager --lines=15 status vernatun-bot.service || true
  exit 0
fi

# Первый раз / legacy: install + start
bash scripts/vps-start-bot.sh
