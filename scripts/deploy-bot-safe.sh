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
test "$(cat "$live/.deployed-revision")" = "751e8f527eed7670c36691e4b4b735d31791b703" || { echo 'Live revision changed; stopping before deployment'; exit 1; }
test -s "$base/.env"
test ! -e "$work"
mkdir -p "$work" "$backup" "$old"
tar -xzf "$archive" -C "$work"
stage="$work/bot"
# Check every source path the standard swap would replace against the live base.
python3 - "$live" "$stage" <<'VERIFY_ARTICLE_BASE'
import hashlib, pathlib, sys
live, stage = map(pathlib.Path, sys.argv[1:])
changed = {"src/index.ts":"44c65654b8b8f34851e431077f8d01ca3fd0695374ce19868f520462c7bb1d56",
           "prisma/schema.prisma":"7c28a957cc73c14ac233a9550c403b9a8a32b93894ea6c3b23ea02887b480f2d"}
added = {"src/content/articleAnnouncements.ts", "scripts/article-announcement-selftest.ts",
         "prisma/migrations/20261203203000_article_announcement/migration.sql"}
def inventory(root):
    files = {}
    for name in ("src","scripts","prisma","resources","welcome","package.json","package-lock.json","tsconfig.json","eslint.config.js","forum-topic-commands.txt"):
        target = root / name
        for f in sorted(target.rglob("*")) if target.is_dir() else [target]:
            if f.is_symlink(): raise SystemExit("Unexpected source symlink: "+str(f.relative_to(root)))
            if not f.is_file() or "__pycache__" in f.parts: continue
            data = f.read_bytes()
            if f.suffix == ".sql": data = data.replace(b"\r\n",b"\n")
            files[f.relative_to(root).as_posix()] = hashlib.sha256(data).hexdigest()
    return files
before, after = inventory(live), inventory(stage)
unexpected = sorted(k for k in set(before)|set(after) if k not in added|set(changed) and before.get(k)!=after.get(k))
if unexpected or not all(before.get(k)==h for k,h in changed.items()) or not all(k in after and k not in before for k in added):
    raise SystemExit("Live source differs from the verified article base: "+", ".join(unexpected[:20]))
print("ARTICLE_EXACT_LIVE_SOURCE_BASE_OK")
VERIFY_ARTICLE_BASE
test -s "$stage/package-lock.json"
test -s "$stage/resources/fonts/NotoSansArmenian.ttf"
test -s "$stage/resources/fonts/GolosText.ttf"
ln -s "$base/.env" "$work/.env"
ln -s "$live/assets" "$stage/assets"
export STAGE_BOT="$stage" LIVE_BOT="$live" BACKUP_DIR="$backup"
cd "$live"
node --input-type=module <<'NODE'
import {createHash} from 'node:crypto'; import {config} from 'dotenv'; import {spawnSync} from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path';
config({path:'../.env'});
const url=new URL(process.env.DATABASE_URL);
const env={...process.env,PGHOST:url.hostname,PGPORT:url.port||'5432',PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGDATABASE:decodeURIComponent(url.pathname.slice(1))};
const r=spawnSync('pg_dump',['--format=custom','--file='+path.join(process.env.BACKUP_DIR,'database.dump')],{env,stdio:['ignore','ignore','pipe']});
if(r.error||r.status!==0) throw Error('Database backup failed; no deployment performed');
function migrations(root){const p=path.join(root,'prisma/migrations');return fs.readdirSync(p).filter(n=>fs.existsSync(path.join(p,n,'migration.sql'))).sort().map(n=>[n,fs.readFileSync(path.join(p,n,'migration.sql'),'utf8').replace(/\r\n/g,'\n')]);}
const liveMigrations=migrations(process.env.LIVE_BOT),stageMigrations=migrations(process.env.STAGE_BOT);
if(JSON.stringify(stageMigrations)!==JSON.stringify(liveMigrations)){
  const added=stageMigrations.filter(([name])=>!liveMigrations.some(([existing])=>existing===name));
  const kept=stageMigrations.filter(([name])=>liveMigrations.some(([existing])=>existing===name));
  if(JSON.stringify(kept)!==JSON.stringify(liveMigrations)||added.length!==1||
     added[0][0]!=='20261203203000_article_announcement'||
     createHash('sha256').update(added[0][1]).digest('hex')!=='e0d5bc4b29e300814edb820365d8e56587e1e5ae26b92f2c5a09a251cee6416e')
    throw Error('Unexpected migration delta requires inspection; no database or service changes made');
  fs.writeFileSync(path.join(process.env.BACKUP_DIR,'apply-article-migration'),'1',{flag:'wx'});
}
console.log('DATABASE_BACKUP_OK; MIGRATION_DELTA_CHECKED');
NODE
tar --exclude=bot/node_modules --exclude=bot/data --exclude=bot/memory --exclude=bot/logs --exclude=bot/assets -czf "$backup/code-and-env.tgz" -C "$base" .env bot
# Export only the browser cache path to the build/test subprocesses.
browser_path="$(node --input-type=module -e "import {config} from 'dotenv'; config({path:'../.env'}); process.stdout.write(process.env.PLAYWRIGHT_BROWSERS_PATH||'')")"
export PLAYWRIGHT_BROWSERS_PATH="$browser_path"
export VERNATUN_VOCAB_TEST_OUTPUT="$work/evidence"
cd "$stage"
npm ci --no-audit --no-fund
npm run build
node scripts/announce-worker-selftest.mjs
./node_modules/.bin/tsx scripts/announce-poster-review-selftest.ts
if test -e "$backup/apply-article-migration"; then
  # Verify the previous schema before allowing the one reviewed, additive table.
  (cd "$live" && ./node_modules/.bin/dotenv -e "$base/.env" -- ./node_modules/.bin/prisma migrate status)
else
  ./node_modules/.bin/dotenv -e "$base/.env" -- ./node_modules/.bin/prisma migrate status
fi
./node_modules/.bin/tsx --test scripts/article-announcement-selftest.ts
./node_modules/.bin/tsx scripts/announce-sheet-fetch-selftest.ts
node scripts/announcement-sheet-health-selftest.mjs
./node_modules/.bin/tsx scripts/schedule-selftest.ts
node scripts/google-sheets/events-writer-selftest.mjs
VERNATUN_APPS_SCRIPT_BUNDLE=1 node scripts/google-sheets/events-writer-selftest.mjs
node scripts/google-sheets/topics-writer-selftest.mjs
./node_modules/.bin/tsx scripts/vocab-topic-selftest.ts
for task in vocab-subscription:selftest vocab-subscription-flow:selftest vocab-subscription-independent:selftest vocab-subscription-renderer:selftest organizer-recovery:selftest; do npm run "$task"; done
node scripts/manual-questions-timeout-regression-selftest.mjs
./node_modules/.bin/tsx scripts/manual-questions-stage-regression-selftest.ts
node --check scripts/announce-subscription-worker.mjs
grep -q 'vocab-generation' scripts/announce-subscription-worker.mjs
if [[ "${VERNATUN_SCHEDULE_ASR_SMOKE:-0}" == "1" ]]; then
  SCHEDULE_SMOKE_ENV="$base/.env" SCHEDULE_ASR_EVIDENCE_DIR="$work/evidence" /usr/bin/node scripts/schedule-asr-smoke.mjs
fi
# Retain only synthetic fixture evidence in the caller's artifact location.
mkdir -p /home/Infinity/vernatun-deploy-evidence
cp "$work/evidence/"* /home/Infinity/vernatun-deploy-evidence/
chown -R Infinity:Infinity /home/Infinity/vernatun-deploy-evidence
if [[ "${VERNATUN_DEPLOY_STAGE_ONLY:-0}" == "1" ]]; then
  echo "STAGED_RELEASE_VALIDATED revision=$revision production_unchanged=true"
  exit 0
fi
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
article_channel="${VERNATUN_DEPLOY_ARTICLE_CHANNEL:-}"
[[ -z "$article_channel" || "$article_channel" == "@mosarmclub" ]] || { echo "Unexpected article channel"; exit 2; }
article_dropin=/etc/systemd/system/vernatun-bot.service.d/article-channel.conf
if [[ -n "$article_channel" && -e "$article_dropin" ]]; then cp -a "$article_dropin" "$backup/article-channel.conf"; fi
dropin=/etc/systemd/system/vernatun-bot.service.d/vocab-queue.conf
if test -e "$dropin"; then cp -a "$dropin" "$backup/vocab-queue.conf"; fi
if test -e "$live/.deployed-revision"; then cp -a "$live/.deployed-revision" "$backup/deployed-revision"; fi
paths=(src dist scripts prisma resources welcome package.json package-lock.json tsconfig.json eslint.config.js forum-topic-commands.txt node_modules)
swapped=0
worker_changed=0
worker_stopped=0
dropin_changed=0
article_dropin_changed=0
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
  if ((article_dropin_changed)); then
    if test -e "$backup/article-channel.conf"; then cp -a "$backup/article-channel.conf" "$article_dropin"; else rm -f "$article_dropin"; fi
    systemctl daemon-reload
  fi
  if ((dropin_changed)); then if test -e "$backup/vocab-queue.conf"; then cp -a "$backup/vocab-queue.conf" "$dropin"; else rm -f "$dropin"; fi; systemctl daemon-reload; fi
  if ((queue_permissions_changed)); then chmod "$queue_mode" /var/lib/vernatun-announce/queue; chmod "$results_mode" /var/lib/vernatun-announce/results; fi
  if test -f "$backup/announcement-topic-backfill-state.json"; then
    /usr/bin/node --input-type=module <<'NODE'
import fs from 'node:fs'; import path from 'node:path';
const b=process.env.BACKUP_DIR, state=JSON.parse(fs.readFileSync(path.join(b,'announcement-topic-backfill-state.json'),'utf8'));
const temp=state.path+'.rollback-topic.tmp'; fs.copyFileSync(path.join(b,'last-announcement-before-topic.json'),temp); fs.chmodSync(temp,state.mode); fs.chownSync(temp,state.uid,state.gid); fs.renameSync(temp,state.path);
console.log('HISTORICAL_TOPIC_BACKFILL_ROLLED_BACK');
NODE
  fi
  if ((swapped)); then systemctl start vernatun-bot.service || true; fi
  echo "DEPLOYMENT_FAILED_ROLLBACK_ATTEMPTED backup=$backup"
  exit "$result"
}
trap 'rollback "$?" "$LINENO"' ERR
if test -e "$backup/apply-article-migration"; then
  (cd "$stage" && ./node_modules/.bin/dotenv -e "$base/.env" -- ./node_modules/.bin/prisma migrate deploy &&
    ./node_modules/.bin/dotenv -e "$base/.env" -- ./node_modules/.bin/prisma migrate status)
fi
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
worker_needs_update=0
if ! cmp -s "$stage/scripts/announce-subscription-worker.mjs" /opt/vernatun-announce/worker.mjs; then
worker_needs_update=1
worker_stopped=1
systemctl stop vernatun-announce.service
node --input-type=module <<'NODE'
import fs from 'node:fs';
const root='/var/lib/vernatun-announce';
for(const sub of ['queue','running'])if(fs.existsSync(root+'/'+sub)&&fs.readdirSync(root+'/'+sub).some(n=>n.endsWith('.json')))throw Error('Worker job detected after stop; leave existing worker code intact');
NODE
fi
# Recover this historical published title only from its retained, matching published result.
# Future publications carry their authoritative title in metadata directly.
node --input-type=module <<'NODE'
import {config} from 'dotenv'; import fs from 'node:fs'; import path from 'node:path'; import {createHash} from 'node:crypto';
config({path:'../.env'});
const metaPath=process.env.BROADCASTER_LAST_ANNOUNCE_META?.trim()||path.join(process.env.LIVE_BOT,'data/last_meeting_announce.json');
const meta=JSON.parse(fs.readFileSync(metaPath,'utf8'));
const digest=createHash('sha256').update(String(meta.announceText||'').trim()).digest('hex');
if(!meta.topicTitle && digest==='4031f5e3a4552fa7c95f28d0ab6a105a666547701426540b520e62f9ffeef4da' && meta.publishedAt==='2026-11-15T14:41:53.824Z'){
  const retained=JSON.parse(fs.readFileSync('/var/lib/vernatun-announce/results/58a5f6d6-681d-42f8-9ac3-16b56947d483.json','utf8'));
  const title=retained.fields?.title, original=String(retained.fields?.post_text||'').trim(), stored=String(meta.announceText).trim();
  const norm=s=>s.replace(/\s+/g,' ').trim();
  if(title!=='Честность против вежливости'||original.length<100||norm(original).slice(0,100)!==norm(stored).slice(0,100)) throw Error('Retained historical title does not match published source');
  const stat=fs.statSync(metaPath), b=process.env.BACKUP_DIR;
  fs.copyFileSync(metaPath,path.join(b,'last-announcement-before-topic.json'));
  fs.writeFileSync(path.join(b,'announcement-topic-backfill-state.json'),JSON.stringify({path:metaPath,mode:stat.mode&0o777,uid:stat.uid,gid:stat.gid}));
  const temp=metaPath+'.topic-backfill.tmp'; fs.writeFileSync(temp,JSON.stringify({...meta,topicTitle:title},null,2),{mode:stat.mode&0o777}); fs.chmodSync(temp,stat.mode&0o777); fs.chownSync(temp,stat.uid,stat.gid); fs.renameSync(temp,metaPath);
  console.log('HISTORICAL_TOPIC_BACKFILLED',title);
}else console.log('HISTORICAL_TOPIC_BACKFILL_NOT_NEEDED_OR_SOURCE_CHANGED');
NODE
for p in "${paths[@]}"; do
  if test -e "$live/$p"; then mv "$live/$p" "$old/$p"; else touch "$old/.absent-$p"; fi
  if test -e "$stage/$p"; then mv "$stage/$p" "$live/$p"; fi
done
for p in "${paths[@]}"; do if test -e "$live/$p"; then chown -R vernatun-bot:vernatun-bot "$live/$p"; fi; done
mkdir -p "$(dirname "$dropin")"
if [[ -n "$article_channel" ]]; then
  article_dropin_changed=1
  printf '[Service]\nEnvironment=VERNATUN_ARTICLE_CHANNEL=%s\n' "$article_channel" > "$work/article-channel.conf"
  install -m 0644 "$work/article-channel.conf" "$article_dropin"
fi
dropin_changed=1
printf '[Service]\nSupplementaryGroups=vernatun-announce\n' > "$dropin"
systemctl daemon-reload
queue_permissions_changed=1
chmod 2770 /var/lib/vernatun-announce/queue /var/lib/vernatun-announce/results
if ((worker_needs_update)); then
worker_changed=1
install -m 644 "$live/scripts/announce-subscription-worker.mjs" /opt/vernatun-announce/worker-next.mjs
mv /opt/vernatun-announce/worker-next.mjs /opt/vernatun-announce/worker.mjs
systemctl restart vernatun-announce.service
else echo "WORKER_UNCHANGED_NOT_RESTARTED"; fi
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
if [[ -n "$article_channel" ]]; then
  # Report only safe status fields. These Bot API calls never post in the channel.
  VERNATUN_ARTICLE_CHECK_CHANNEL="$article_channel" node --input-type=module <<'NODE'
import {config} from "dotenv";
import {Telegram} from "telegraf";
config({path:"../.env"});
const channel=process.env.VERNATUN_ARTICLE_CHECK_CHANNEL;
try {
  const {createTelegramProxyAgent} = await import("./dist/telegram/proxy.js");
  const agent=createTelegramProxyAgent(process.env.TELEGRAM_PROXY_URL);
  const telegram=new Telegram(process.env.BOT_TOKEN, agent ? {agent} : {});
  const [me,chat]=await Promise.all([telegram.getMe(),telegram.getChat(channel)]);
  const membership=await telegram.getChatMember(chat.id,me.id);
  const canPost=chat.type==="channel" && (membership.status==="creator" || (membership.status==="administrator" && membership.can_post_messages===true));
  console.log("ARTICLE_CHANNEL_ACCESS", channel, "type="+chat.type, "bot=@"+me.username, "status="+membership.status, "can_post="+canPost);
} catch (error) {
  console.log("ARTICLE_CHANNEL_ACCESS",channel,"unconfirmed", "code="+(Number(error?.response?.error_code)||0));
}
NODE
  echo "ARTICLE_CHANNEL_CONFIGURED=$article_channel"
fi
trap - ERR
echo "DEPLOYMENT_OK revision=$revision bot_pid=$pid backup=$backup"



