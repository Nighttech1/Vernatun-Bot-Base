#!/usr/bin/env bash
set -euo pipefail
BOT="/home/infinity/Vernatun bot/bot"
cd "$BOT"

# Copy updated installer if present in /tmp
for f in vps-install-systemd.sh vps-start-bot.sh vps-cleanup-old-logs.sh; do
  if [[ -f "/tmp/$f" ]]; then
    cp "/tmp/$f" "scripts/$f"
    sed -i 's/\r$//' "scripts/$f"
    chmod +x "scripts/$f"
  fi
done

if [[ -f /home/infinity/Vernatun ]] && [[ ! -d /home/infinity/Vernatun ]]; then
  echo "Removing stray file /home/infinity/Vernatun"
  rm -f /home/infinity/Vernatun
fi

bash scripts/vps-install-systemd.sh
sudo systemctl reset-failed vernatun-bot.service || true
sudo systemctl restart vernatun-bot.service
sleep 4
systemctl is-active vernatun-bot.service
systemctl --no-pager --lines=25 status vernatun-bot.service
echo "---- unit ----"
sudo cat /etc/systemd/system/vernatun-bot.service
echo "---- log ----"
tail -n 20 logs/bot-run.log || true
bash scripts/vps-cleanup-old-logs.sh
systemctl --no-pager list-timers vernatun-bot-log-cleanup.timer
