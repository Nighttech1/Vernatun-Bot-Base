#!/usr/bin/env bash
# Устанавливает systemd unit + timer очистки логов (нужен sudo).
# Идемпотентно: можно вызывать из каждого деплоя.
set -euo pipefail

if [[ -n "${VERNATUN_BOT_DIR:-}" ]]; then
  BOT_ROOT="${VERNATUN_BOT_DIR}"
else
  BOT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
fi
cd "$BOT_ROOT"
[[ "$BOT_ROOT" == /opt/vernatun-bot/bot ]] || { echo "Unexpected BOT_ROOT" >&2; exit 1; }
id vernatun-bot >/dev/null 2>&1 || useradd --system --home-dir /var/lib/vernatun-bot --create-home --shell /usr/sbin/nologin vernatun-bot
chown root:vernatun-bot "$(dirname "$BOT_ROOT")"
chmod 750 "$(dirname "$BOT_ROOT")"
install -d -m 750 -o vernatun-bot -g vernatun-bot /var/lib/vernatun-bot
chown -R vernatun-bot:vernatun-bot "$BOT_ROOT"
# Windows tar archives may carry world-writable directory modes.
chmod -R o-w "$BOT_ROOT"
chown root:vernatun-bot "$BOT_ROOT/../.env"
chmod 640 "$BOT_ROOT/../.env"

mkdir -p "${BOT_ROOT}/logs"

mkdir -p /var/backups/vernatun-bot/units
for unit in vernatun-bot.service vernatun-bot-log-cleanup.service vernatun-bot-log-cleanup.timer; do
  if [[ -f "/etc/systemd/system/$unit" ]]; then
    cp -a "/etc/systemd/system/$unit" "/var/backups/vernatun-bot/units/$unit.$(date -u +%Y%m%dT%H%M%SZ)-$$"
  fi
done
tmp_unit="$(mktemp)"
tmp_clean="$(mktemp)"
tmp_timer="$(mktemp)"

cat >"$tmp_unit" <<EOF
[Unit]
Description=Vernatun Telegram Bot
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=120
StartLimitBurst=8

[Service]
Type=simple
User=vernatun-bot
Group=vernatun-bot
WorkingDirectory=${BOT_ROOT}
# bash wrapper: путь с пробелами + файл logs/bot-run.log (append не режет путь)
ExecStart=/bin/bash -c 'mkdir -p logs; exec /usr/bin/node dist/index.js >>logs/bot-run.log 2>&1'
Restart=always
RestartSec=5
KillMode=mixed
TimeoutStopSec=20
SyslogIdentifier=vernatun-bot

[Install]
WantedBy=multi-user.target
EOF

cat >"$tmp_clean" <<EOF
[Unit]
Description=Vernatun bot log cleanup (older than 15 days)
After=network.target

[Service]
Type=oneshot
User=vernatun-bot
Group=vernatun-bot
WorkingDirectory=${BOT_ROOT}
ExecStart=/bin/bash -c 'exec bash scripts/vps-cleanup-old-logs.sh'
Nice=10
EOF

cat >"$tmp_timer" <<'EOF'
[Unit]
Description=Daily Vernatun bot log cleanup (15 days)

[Timer]
OnCalendar=daily
Persistent=true
RandomizedDelaySec=30m

[Install]
WantedBy=timers.target
EOF

sudo cp "$tmp_unit" /etc/systemd/system/vernatun-bot.service
sudo cp "$tmp_clean" /etc/systemd/system/vernatun-bot-log-cleanup.service
sudo cp "$tmp_timer" /etc/systemd/system/vernatun-bot-log-cleanup.timer
rm -f "$tmp_unit" "$tmp_clean" "$tmp_timer"

sudo systemctl daemon-reload
sudo systemctl enable vernatun-bot.service
sudo systemctl enable vernatun-bot-log-cleanup.timer
sudo systemctl start vernatun-bot-log-cleanup.timer

echo "Installed: /etc/systemd/system/vernatun-bot.service"
echo "Installed: vernatun-bot-log-cleanup.service + .timer"
systemctl --no-pager is-enabled vernatun-bot.service || true
systemctl --no-pager is-enabled vernatun-bot-log-cleanup.timer || true
systemctl --no-pager list-timers vernatun-bot-log-cleanup.timer || true
