#!/usr/bin/env bash
echo 'Retired. Use the guarded GitHub Actions workflow in scripts/release/README.md.' >&2
exit 2
# Выполнять на VPS после загрузки ~/bot-deploy.tgz (см. ZAPUSK-BOTA-NA-SERVERE.txt).
# VERNATUN_DEPLOY_FAST=1 — пропуск npm install/assets:prepare при неизменном lock, короткий набор selftest.
set -euo pipefail
BOT_DIR="${BOT_DIR:-/opt/vernatun-bot/bot}"
[[ "$BOT_DIR" == /opt/vernatun-bot/bot ]] || { echo "Unexpected BOT_DIR" >&2; exit 1; }
exec 9>/var/lock/vernatun-bot-deploy.lock
flock -n 9 || { echo "Another Vernatun deployment is running" >&2; exit 1; }
FAST="${VERNATUN_DEPLOY_FAST:-0}"
cd "$BOT_DIR"
echo "PWD=$(pwd) FAST=$FAST"

# Back up the installed code, configuration and user files before replacement.
# Never initialize or seed a database during an update.
umask 077
BACKUP_DIR="/var/backups/vernatun-bot/$(date -u +%Y%m%dT%H%M%SZ)-$$"
mkdir -p "$BACKUP_DIR"
test -s ../.env || { echo "Working .env must be provisioned before deployment" >&2; exit 1; }
tar --exclude=bot/node_modules --exclude=bot/dist -czf "$BACKUP_DIR/project.tgz" -C .. .env bot
if [[ -d node_modules/dotenv ]]; then
  VERNATUN_DB_BACKUP="$BACKUP_DIR/database.dump" node --input-type=module <<'NODE'
import { config } from 'dotenv';
import { spawnSync } from 'node:child_process';
config({path:'../.env'});
const u = new URL(process.env.DATABASE_URL);
const result = spawnSync('pg_dump', ['--format=custom','--file='+process.env.VERNATUN_DB_BACKUP], {
  env:{...process.env,PGHOST:u.hostname,PGPORT:u.port||'5432',PGUSER:decodeURIComponent(u.username),PGPASSWORD:decodeURIComponent(u.password),PGDATABASE:decodeURIComponent(u.pathname.slice(1))},
  stdio:['ignore','ignore','pipe']
});
if(result.error || result.status !== 0) { console.error('Working database backup failed; deployment aborted'); process.exit(1); }
NODE
else
  echo "Existing dependency installation required for database backup; provision initial deployment explicitly" >&2
  exit 1
fi
# Extract into a staging directory and reject state files even if a caller packaged them.
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
if [[ "${VERNATUN_DEPLOY_DELTA:-0}" == "1" ]]; then
  VERNATUN_STAGE="$STAGE" python3 <<'PYEXTRACT'
import os, pathlib, tarfile
stage = pathlib.Path(os.environ['VERNATUN_STAGE']).resolve()
with tarfile.open(pathlib.Path.home() / 'bot-deploy.tgz') as archive:
    for member in archive.getmembers():
        path = pathlib.PurePosixPath(member.name)
        if path.is_absolute() or '..' in path.parts or not (member.isfile() or member.isdir()):
            raise SystemExit('Unsafe delta archive member')
        if not (stage / member.name).resolve().is_relative_to(stage):
            raise SystemExit('Delta archive path escapes staging directory')
    archive.extractall(stage)
PYEXTRACT
  python3 "$HOME/vps-deploy-delta.py" verify "$BOT_DIR" --stage "$STAGE"
  rm -f "$STAGE/deploy-delta-manifest.json"
else
  tar -xzf "$HOME/bot-deploy.tgz" -C "$STAGE"
fi
for state in .env data memory logs assets node_modules; do
  rm -rf -- "$STAGE/$state"
done
# Normalize staged shell scripts before installation, never a running file.
if [[ -d "$STAGE/scripts" ]]; then find "$STAGE/scripts" -type f -name '*.sh' -exec sed -i 's/\r$//' {} +; fi
# Only source/build directories are removed; persistent files stay in place.
if [[ "${VERNATUN_DEPLOY_DELTA:-0}" != "1" ]]; then rm -rf -- "$BOT_DIR/src"; fi
rm -rf -- "$BOT_DIR/dist"
# Replace each file atomically so an already executing shell keeps its inode.
VERNATUN_STAGE="$STAGE" VERNATUN_DEST="$BOT_DIR" python3 <<'PYATOMIC'
import os, pathlib, shutil, tempfile
source = pathlib.Path(os.environ['VERNATUN_STAGE'])
target = pathlib.Path(os.environ['VERNATUN_DEST'])
for root, dirs, files in os.walk(source):
    destination = target / pathlib.Path(root).relative_to(source)
    destination.mkdir(parents=True, exist_ok=True)
    for name in files:
        fd, temporary = tempfile.mkstemp(prefix='.deploy-', dir=destination)
        os.close(fd)
        try:
            shutil.copy2(pathlib.Path(root) / name, temporary)
            os.replace(temporary, destination / name)
        finally:
            if os.path.exists(temporary): os.unlink(temporary)
PYATOMIC
echo "Backup: $BACKUP_DIR"
LOCK_HASH="$(md5sum package-lock.json 2>/dev/null | awk '{print $1}' || echo unknown)"
LOCK_STAMP=".deploy-package-lock.md5"
if [[ -f "$LOCK_STAMP" ]] && [[ "$(cat "$LOCK_STAMP")" == "$LOCK_HASH" ]] && [[ -d node_modules ]]; then
  echo "Skip npm install (package-lock.json unchanged)"
else
  echo "npm install (lock changed or first deploy)"
  npm ci --no-audit --no-fund
  echo "$LOCK_HASH" > "$LOCK_STAMP"
fi

if [[ "${VERNATUN_SYNC_ASSETS:-0}" == "1" ]] && [[ "$FAST" != "1" ]] && [[ -d "../announce pictures" ]] && [[ -f "../logo/logo.jpg" ]]; then
  echo "Preparing backgrounds + logo from repo (announce pictures, logo/)..."
  VERNATUN_REPO_ROOT="$(cd .. && pwd)" npm run assets:prepare
elif [[ "${VERNATUN_SYNC_ASSETS:-0}" == "1" ]] && [[ "$FAST" == "1" ]]; then
  echo "Fast deploy: skip assets:prepare"
  if [[ -f "../logo/logo-removebg-preview.png" ]] || [[ -f "../logo/logo.png" ]]; then
    echo "Bundling logo-icon from ../logo ..."
    VERNATUN_REPO_ROOT="$(cd .. && pwd)" npm run assets:logo-icon || true
  fi
else
  echo "Skip assets:prepare (no ../announce pictures or ../logo/logo.jpg on server)"
fi

npm run build
if systemctl cat vernatun-bot.service &>/dev/null; then systemctl stop vernatun-bot.service; fi
npx dotenv-cli -e ../.env -- prisma migrate deploy


run_selftests() {
  if [[ "${VERNATUN_DEPLOY_OFFLINE:-0}" != "1" ]]; then npx dotenv-cli -e ../.env -- npm run ai:selftest; else echo "Offline checks: skipping paid AI probes"; fi
  npx dotenv-cli -e ../.env -- npm run announce-subscription:selftest
  npm run organizer-recovery:selftest
  # Subscription vocab contract is checked in both full and fast deployments.
  npm run vocab-subscription:selftest
  npm run vocab-subscription-flow:selftest
  npm run vocab-subscription-renderer:selftest
  if [[ "$FAST" == "1" ]]; then
    npm run vocab-renderer:selftest
    npm run vocab-announce-words:selftest
    npm run vocab-bg-prompt:selftest
    npm run vocab-intro-prompt:selftest
    npm run preflight-poster:selftest
    npm run meeting-report:selftest
    if [[ "${VERNATUN_DEPLOY_OFFLINE:-0}" != "1" ]]; then npm run content:selftest; fi
    echo "Fast selftests OK"
    return 0
  fi

  if [[ "${VERNATUN_DEPLOY_OFFLINE:-0}" != "1" ]]; then npx dotenv-cli -e ../.env -- npm run content:selftest; fi
  npm run broadcast-routing:selftest
  npm run announce-publish-targets:selftest
  npm run announce-publish-thread:selftest
  npm run bot-listen-routing:selftest
  npm run announce-json-parse:selftest
  npm run announce-background-pick:selftest
  npm run announce-regen-background:selftest
  npm run announce-render-bg:selftest
  npm run announce-bg-source-map:selftest
  npm run announce-llm-brief:selftest
  npm run meeting-report:selftest
  npm run meeting-report-llm:selftest
  npm run preflight-poster:selftest
  npm run vocab-renderer:selftest
  npm run vocab-announce-words:selftest
  npm run vocab-bg-prompt:selftest
  npm run vocab-intro-prompt:selftest
  npm run gamification:selftest
  npm run games:selftest
  npm run cartel:selftest
  npm run forum-topic:selftest
  npm run ranks:selftest
  npm run rank-title-sync:selftest
  npm run add-points-parse:selftest
  npm run karma-reply:selftest
  npm run broadcaster:selftest
  npm run invite-poll-list:selftest
  npm run invite-stats-selection:selftest
  npm run invite-payment:selftest
  npm run invite-audience:selftest
  npm run invite-menu-flow:selftest
  npm run meeting-date-catchup:selftest
  bash scripts/systemd-selftest.sh
  echo "Full selftests OK"
}

run_selftests

# Keep the isolated worker code in sync without replacing account credentials or queued data.
if systemctl cat vernatun-announce.service &>/dev/null && [[ -f scripts/announce-subscription-worker.mjs ]]; then
  if ! cmp -s scripts/announce-subscription-worker.mjs /opt/vernatun-announce/worker.mjs; then
    node --check scripts/announce-subscription-worker.mjs
    cp -a /opt/vernatun-announce/worker.mjs "$BACKUP_DIR/subscription-worker.mjs"
    install -m 644 scripts/announce-subscription-worker.mjs /opt/vernatun-announce/worker-next.mjs
    mv -f /opt/vernatun-announce/worker-next.mjs /opt/vernatun-announce/worker.mjs
    systemctl restart vernatun-announce.service
  fi
fi

echo "Selftests OK — останавливаем предыдущий процесс бота (если был)."
if systemctl cat vernatun-bot.service &>/dev/null; then
  sudo systemctl stop vernatun-bot.service || true
fi
bash scripts/vps-install-systemd.sh
bash scripts/vps-start-bot.sh
# Разовая проверка очистки логов (не ждём timer)
bash scripts/vps-cleanup-old-logs.sh || true
systemctl --no-pager is-active vernatun-bot.service
systemctl --no-pager list-timers vernatun-bot-log-cleanup.timer || true
