#!/usr/bin/env bash
# Удаляет файлы логов бота старше RETENTION_DAYS (по умолчанию 15).
# Вызывается systemd timer vernatun-bot-log-cleanup.timer или вручную.
set -euo pipefail

if [[ -n "${VERNATUN_BOT_DIR:-}" ]]; then
  BOT_ROOT="${VERNATUN_BOT_DIR}"
else
  BOT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
fi
cd "$BOT_ROOT"

RETENTION_DAYS="${VERNATUN_LOG_RETENTION_DAYS:-15}"
LOG_DIR="${BOT_ROOT}/logs"
mkdir -p "$LOG_DIR"

echo "[log-cleanup] BOT_ROOT=${BOT_ROOT} retention=${RETENTION_DAYS}d"

deleted=0
while IFS= read -r -d '' f; do
  echo "[log-cleanup] delete: $f"
  rm -f -- "$f"
  deleted=$((deleted + 1))
done < <(
  find "$LOG_DIR" -type f \( -name '*.log' -o -name '*.log.*' -o -name '*.ndjson' \) -mtime "+${RETENTION_DAYS}" -print0 2>/dev/null
  find "$BOT_ROOT" -maxdepth 1 -type f \( \
    -name 'bot-run.log' -o -name 'bot-run.log.*' -o -name 'debug-*.log' -o -name '*.log' \
  \) -mtime "+${RETENTION_DAYS}" -print0 2>/dev/null
)

# Если текущий лог разросся без mtime-ротации — обрежем хвост до ~20 МБ (оставить конец).
CURRENT="${LOG_DIR}/bot-run.log"
MAX_BYTES=$((20 * 1024 * 1024))
if [[ -f "$CURRENT" ]]; then
  size="$(wc -c <"$CURRENT" | tr -d ' ')"
  if [[ "$size" -gt "$MAX_BYTES" ]]; then
    echo "[log-cleanup] truncate large ${CURRENT} (${size} bytes → last ${MAX_BYTES})"
    tail -c "$MAX_BYTES" "$CURRENT" >"${CURRENT}.tmp" && mv -f "${CURRENT}.tmp" "$CURRENT"
  fi
fi

echo "[log-cleanup] done, removed=${deleted}"
