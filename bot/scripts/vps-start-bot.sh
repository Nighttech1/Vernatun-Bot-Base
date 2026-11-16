#!/usr/bin/env bash
# Старт/рестарт бота через systemd (Restart=always).
# Legacy nohup — только если unit ещё не установлен.
set -euo pipefail
BOT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$BOT_ROOT"
: "${BOT_ROOT:?}"

mkdir -p logs

if [[ -f /etc/systemd/system/vernatun-bot.service ]] || systemctl cat vernatun-bot.service &>/dev/null; then
  # Обновить unit с актуальным путём (идемпотентно)
  bash scripts/vps-install-systemd.sh
  sudo systemctl restart vernatun-bot.service
  sleep 2
  if systemctl is-active --quiet vernatun-bot.service; then
    echo "PID=$(systemctl show -p MainPID --value vernatun-bot.service)"
    systemctl --no-pager --lines=15 status vernatun-bot.service || true
    tail -n 20 logs/bot-run.log 2>/dev/null || true
    exit 0
  fi
  echo "systemd vernatun-bot.service failed to become active" >&2
  systemctl --no-pager --lines=40 status vernatun-bot.service || true
  exit 1
fi

echo "WARN: vernatun-bot.service not found — installing systemd unit..."
bash scripts/vps-install-systemd.sh
sudo systemctl restart vernatun-bot.service
sleep 2
echo "PID=$(systemctl show -p MainPID --value vernatun-bot.service)"
systemctl --no-pager --lines=15 status vernatun-bot.service || true
tail -n 20 logs/bot-run.log 2>/dev/null || true
