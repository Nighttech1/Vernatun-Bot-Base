#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
archive="$1"
revision="$2"
[[ "$revision" =~ ^[a-f0-9]{40}$ ]] || exit 2
[[ "$archive" =~ ^/home/Infinity/vernatun-release-[a-f0-9]{40}\.tgz$ ]] || exit 2
base=/opt/vernatun-bot
live="$base/bot"
work="$base/.deploy-$revision"
backup="/var/backups/vernatun-bot/actions-$revision"
old="$base/.rollback-$revision"
exec 9>/var/lock/vernatun-bot-deploy.lock
flock -n 9 || { echo 'Another deployment is running'; exit 1; }
test -s "$base/.env"
test ! -e "$work"
mkdir -p "$work" "$backup" "$old"
tar -xzf "$archive" -C "$work"
stage="$work/bot"
test -s "$stage/package-lock.json"
test -s "$stage/resources/fonts/NotoSansArmenian.ttf"
test -s "$stage/resources/fonts/GolosText.ttf"
ln -s "$base/.env" "$work/.env"
ln -s "$live/assets" "$stage/assets"
export STAGE_BOT="$stage" LIVE_BOT="$live" BACKUP_DIR="$backup"
cd "$live"
node --input-type=module <<'NODE'
import {config} from 'dotenv'; import {spawnSync} from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path';
config({path:'../.env'});
const url=new URL(process.env.DATABASE_URL);
const env={...process.env,PGHOST:url.hostname,PGPORT:url.port||'5432',PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGDATABASE:decodeURIComponent(url.pathname.slice(1))};
const r=spawnSync('pg_dump',['--format=custom','--file='+path.join(process.env.BACKUP_DIR,'database.dump')],{env,stdio:['ignore','ignore','pipe']});
if(r.error||r.status!==0) throw Error('Database backup failed; no deployment performed');
function migrations(root){const p=path.join(root,'prisma/migrations');return fs.readdirSync(p).filter(n=>fs.existsSync(path.join(p,n,'migration.sql'))).sort().map(n=>[n,fs.readFileSync(path.join(p,n,'migration.sql'),'utf8').replace(/\r\n/g,'\n')]);}
if(JSON.stringify(migrations(process.env.STAGE_BOT))!==JSON.stringify(migrations(process.env.LIVE_BOT))) throw Error('Migration source delta requires inspection; no database or service changes made');
console.log('DATABASE_BACKUP_OK; MIGRATION_FILES_IDENTICAL');
NODE
tar --exclude=bot/node_modules --exclude=bot/data --exclude=bot/memory --exclude=bot/logs --exclude=bot/assets -czf "$backup/code-and-env.tgz" -C "$base" .env bot
# Export only the browser cache path to the build/test subprocesses.
browser_path="$(node --input-type=module -e "import {config} from 'dotenv'; config({path:'../.env'}); process.stdout.write(process.env.PLAYWRIGHT_BROWSERS_PATH||'')")"
export PLAYWRIGHT_BROWSERS_PATH="$browser_path"
export VERNATUN_VOCAB_TEST_OUTPUT="$work/evidence"
cd "$stage"
npm ci --no-audit --no-fund
npm run build
./node_modules/.bin/dotenv -e "$base/.env" -- ./node_modules/.bin/prisma migrate status
for task in vocab-subscription:selftest vocab-subscription-flow:selftest vocab-subscription-independent:selftest vocab-subscription-renderer:selftest organizer-recovery:selftest; do npm run "$task"; done
node --check scripts/announce-subscription-worker.mjs
grep -q 'vocab-generation' scripts/announce-subscription-worker.mjs
# Retain only synthetic fixture evidence in the caller's artifact location.
mkdir -p /home/Infinity/vernatun-deploy-evidence
cp "$work/evidence/"* /home/Infinity/vernatun-deploy-evidence/
chown -R Infinity:Infinity /home/Infinity/vernatun-deploy-evidence
cd "$live"
node --input-type=module <<'NODE'
import {config} from 'dotenv'; import fs from 'node:fs';import path from 'node:path';
config({path:'../.env'});
const root=process.env.VERNATUN_ANNOUNCE_QUEUE_DIR?.trim()||'/var/lib/vernatun-announce';
if(root!='/var/lib/vernatun-announce') throw Error('Unexpected worker queue root; review required');
const status=JSON.parse(fs.readFileSync(path.join(root,'worker-status.json'),'utf8'));
if(status.busy||status.ready!==true||Date.now()-status.updatedAt>45000) throw Error('Worker not ready/idle; service untouched');
for(const sub of ['queue','running']){if(fs.existsSync(path.join(root,sub))&&fs.readdirSync(path.join(root,sub)).some(n=>n.endsWith('.json')))throw Error('Worker has pending/running jobs; service untouched');}
console.log('WORKER_READY_AND_IDLE');
NODE
test -f /opt/vernatun-announce/worker.mjs
cp -a /opt/vernatun-announce/worker.mjs "$backup/worker.mjs"
dropin=/etc/systemd/system/vernatun-bot.service.d/vocab-queue.conf
if test -e "$dropin"; then cp -a "$dropin" "$backup/vocab-queue.conf"; fi
if test -e "$live/.deployed-revision"; then cp -a "$live/.deployed-revision" "$backup/deployed-revision"; fi
paths=(src dist scripts prisma resources welcome package.json package-lock.json tsconfig.json eslint.config.js forum-topic-commands.txt node_modules)
swapped=0
worker_changed=0
worker_stopped=0
dropin_changed=0
queue_permissions_changed=0
queue_mode="$(stat -c %a /var/lib/vernatun-announce/queue)"
results_mode="$(stat -c %a /var/lib/vernatun-announce/results)"
rollback() {
  local result="$1"
  local failed_line="$2"
  trap - ERR
  set +e
  echo "FAILURE_LINE=$failed_line EXIT=$result"
  systemctl show vernatun-bot.service -p ActiveState -p SubState -p MainPID -p NRestarts -p ExecMainStatus
  systemctl show vernatun-announce.service -p ActiveState -p SubState -p MainPID -p NRestarts -p ExecMainStatus
  if ((swapped)); then
    systemctl stop vernatun-bot.service || true
    for p in "${paths[@]}"; do
      if test -e "$old/$p"; then rm -rf -- "$live/$p"; mv "$old/$p" "$live/$p"; elif test -e "$old/.absent-$p"; then rm -rf -- "$live/$p"; fi
    done
    if test -e "$backup/deployed-revision"; then cp -a "$backup/deployed-revision" "$live/.deployed-revision"; else rm -f "$live/.deployed-revision"; fi
  fi
  if ((worker_changed)); then cp -a "$backup/worker.mjs" /opt/vernatun-announce/worker.mjs; systemctl restart vernatun-announce.service || true; fi
  if ((worker_stopped && !worker_changed)); then systemctl start vernatun-announce.service || true; fi
  if ((dropin_changed)); then if test -e "$backup/vocab-queue.conf"; then cp -a "$backup/vocab-queue.conf" "$dropin"; else rm -f "$dropin"; fi; systemctl daemon-reload; fi
  if ((queue_permissions_changed)); then chmod "$queue_mode" /var/lib/vernatun-announce/queue; chmod "$results_mode" /var/lib/vernatun-announce/results; fi
  if ((swapped)); then systemctl start vernatun-bot.service || true; fi
  echo "DEPLOYMENT_FAILED_ROLLBACK_ATTEMPTED backup=$backup"
  exit "$result"
}
trap 'rollback "$?" "$LINENO"' ERR
systemctl stop vernatun-bot.service
swapped=1
# With callers stopped, recheck the worker to avoid interrupting a request that arrived during staging.
node --input-type=module <<'NODE'
import fs from 'node:fs';
const root='/var/lib/vernatun-announce';
const s=JSON.parse(fs.readFileSync(root+'/worker-status.json','utf8'));
if(s.busy)throw Error('Worker became busy during staging; restore bot without touching worker');
for(const sub of ['queue','running'])if(fs.existsSync(root+'/'+sub)&&fs.readdirSync(root+'/'+sub).some(n=>n.endsWith('.json')))throw Error('New generation job appeared; restore bot without touching worker');
NODE
worker_stopped=1
systemctl stop vernatun-announce.service
node --input-type=module <<'NODE'
import fs from 'node:fs';
const root='/var/lib/vernatun-announce';
for(const sub of ['queue','running'])if(fs.existsSync(root+'/'+sub)&&fs.readdirSync(root+'/'+sub).some(n=>n.endsWith('.json')))throw Error('Worker job detected after stop; leave existing worker code intact');
NODE
for p in "${paths[@]}"; do
  if test -e "$live/$p"; then mv "$live/$p" "$old/$p"; else touch "$old/.absent-$p"; fi
  if test -e "$stage/$p"; then mv "$stage/$p" "$live/$p"; fi
done
for p in "${paths[@]}"; do if test -e "$live/$p"; then chown -R vernatun-bot:vernatun-bot "$live/$p"; fi; done
mkdir -p "$(dirname "$dropin")"
dropin_changed=1
printf '[Service]\nSupplementaryGroups=vernatun-announce\n' > "$dropin"
systemctl daemon-reload
queue_permissions_changed=1
chmod 2770 /var/lib/vernatun-announce/queue /var/lib/vernatun-announce/results
worker_changed=1
install -m 644 "$live/scripts/announce-subscription-worker.mjs" /opt/vernatun-announce/worker-next.mjs
mv /opt/vernatun-announce/worker-next.mjs /opt/vernatun-announce/worker.mjs
systemctl restart vernatun-announce.service
systemctl start vernatun-bot.service
pid="$(systemctl show -p MainPID --value vernatun-bot.service)"
restart_count="$(systemctl show -p NRestarts --value vernatun-bot.service)"
echo "STARTED_BOT pid=$pid restarts=$restart_count"
printf '%s\n' "$revision" > "$live/.deployed-revision"
chown vernatun-bot:vernatun-bot "$live/.deployed-revision"
sleep 12
echo VERIFY_SERVICE_STABILITY
systemctl is-active --quiet vernatun-bot.service
systemctl show vernatun-bot.service -p MainPID -p NRestarts -p ActiveState -p ExecMainStatus
test "$(systemctl show -p MainPID --value vernatun-bot.service)" = "$pid"
test "$(systemctl show -p NRestarts --value vernatun-bot.service)" = "$restart_count"
systemctl is-active --quiet vernatun-announce.service
echo VERIFY_EFFECTIVE_QUEUE_GROUP
pid="$(systemctl show -p MainPID --value vernatun-bot.service)"
test "$pid" -gt 0
announce_gid="$(getent group vernatun-announce | cut -d: -f3)"
grep '^Groups:' "/proc/$pid/status" | grep -qw "$announce_gid"
echo EFFECTIVE_QUEUE_GROUP_OK
runuser -u vernatun-bot -g vernatun-bot -G vernatun-announce -- /usr/bin/node -e 'const fs=require("node:fs");fs.accessSync("/var/lib/vernatun-announce/queue",fs.constants.W_OK|fs.constants.X_OK);fs.accessSync("/var/lib/vernatun-announce/results",fs.constants.R_OK|fs.constants.X_OK);fs.accessSync("/var/lib/vernatun-announce/worker-status.json",fs.constants.R_OK);console.log("NODE_QUEUE_ACCESS_OK",process.getuid(),process.getgroups())'
probe="/var/lib/vernatun-announce/queue/.deployment-group-probe-$revision"
runuser -u vernatun-bot -g vernatun-bot -G vernatun-announce -- touch "$probe"
runuser -u vernatun-bot -g vernatun-bot -G vernatun-announce -- chmod 660 "$probe"
test "$(stat -c %g "$probe")" = "$announce_gid"
runuser -u vernatun-announce -- /usr/bin/node -e 'require("node:fs").accessSync(process.argv[1],require("node:fs").constants.R_OK)' "$probe"
rm "$probe"
cd "$live"
node --input-type=module <<'NODE'
import fs from 'node:fs';
const s=JSON.parse(fs.readFileSync('/var/lib/vernatun-announce/worker-status.json','utf8'));
if(s.ready!==true||Date.now()-s.updatedAt>45000) throw Error('Worker heartbeat not ready');
console.log('WORKER_HEARTBEAT_READY');
NODE
# Run the real offline renderer under the production service identity and effective queue group.
runuser -u vernatun-bot -g vernatun-bot -G vernatun-announce -- env PLAYWRIGHT_BROWSERS_PATH="$browser_path" VERNATUN_VOCAB_TEST_OUTPUT=/tmp/vernatun-vocab-deployed-selftest "$live/node_modules/.bin/tsx" "$live/scripts/vocab-subscription-renderer-selftest.ts"
systemctl is-active --quiet vernatun-bot.service
test "$(systemctl show -p MainPID --value vernatun-bot.service)" = "$pid"
test "$(systemctl show -p NRestarts --value vernatun-bot.service)" = "$restart_count"
test "$(cat "$live/.deployed-revision")" = "$revision"
grep -q 'vocab-generation' /opt/vernatun-announce/worker.mjs
trap - ERR
echo "DEPLOYMENT_OK revision=$revision bot_pid=$pid backup=$backup"
