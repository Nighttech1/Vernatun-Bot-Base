#!/usr/bin/env bash
# Проверка синтаксиса скриптов systemd + dry-run очистки логов.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
fail=0
for f in scripts/vps-cleanup-old-logs.sh scripts/vps-install-systemd.sh scripts/vps-start-bot.sh scripts/vps-restart-bot.sh; do
  if ! bash -n "$f"; then
    echo "FAIL bash -n $f"
    fail=1
  else
    echo "OK bash -n $f"
  fi
done
for f in scripts/systemd/vernatun-bot.service scripts/systemd/vernatun-bot-log-cleanup.service scripts/systemd/vernatun-bot-log-cleanup.timer; do
  if [[ ! -f "$f" ]]; then
    echo "FAIL missing $f"
    fail=1
  else
    echo "OK present $f"
  fi
done
tmp="$(mktemp -d)"
mkdir -p "$tmp/logs"
touch -d '20 days ago' "$tmp/logs/old.log" "$tmp/debug-old.log"
touch "$tmp/logs/fresh.log"
VERNATUN_BOT_DIR="$tmp" VERNATUN_LOG_RETENTION_DAYS=15 bash scripts/vps-cleanup-old-logs.sh
if [[ -f "$tmp/logs/old.log" ]] || [[ -f "$tmp/debug-old.log" ]]; then
  echo "FAIL: old logs not deleted"
  fail=1
else
  echo "OK: old logs deleted"
fi
if [[ ! -f "$tmp/logs/fresh.log" ]]; then
  echo "FAIL: fresh log was deleted"
  fail=1
else
  echo "OK: fresh log kept"
fi
rm -rf "$tmp"
exit "$fail"
