#!/usr/bin/env bash
echo 'Retired. Use the guarded GitHub Actions workflow in scripts/release/README.md.' >&2
exit 2
set -Eeuo pipefail
umask 077
archive=$1; revision=$2
runtime="$(dirname "$0")/runtime.cjs"
[[ $revision =~ ^[a-f0-9]{40}$ ]]
exec 9>/var/lock/vernatun-bot-deploy.lock
flock -w 90 9
live=/opt/vernatun-bot/bot
app=/opt/vernatun-miniapp
prev=$(readlink -e "$app/current")
test -d "$prev/miniapp" || { echo "Active Mini App release missing"; exit 1; }
systemctl is-active vernatun-miniapp vernatun-bot
stage=$(mktemp -d /opt/.vernatun-calendar-XXXXXXXX)
backup=$(mktemp -d /var/backups/vernatun-calendar-XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
tar xf "$archive" -C "$stage"
expected=$(cat "$stage/base")
deployed=$(cat "$live/.deployed-revision")
if [[ "$deployed" == "$revision" ]]; then
  curl -fsS http://127.0.0.1:91/club-app/api/health
  exit 0
fi
test "$deployed" = "$expected" || { echo "Live bot revision $deployed differs from package base $expected"; exit 1; }
cmp "$live/prisma/schema.prisma" "$stage/base-schema.prisma" || { echo "Live Prisma schema differs from package base"; exit 1; }
migration=20261204180000_meeting_format_photos
# A release rolled back after applying its additive migration can be retried.
diff -qr --exclude="$migration" "$live/prisma/migrations" "$stage/base-migrations"
if [[ -e "$live/prisma/migrations/$migration" ]]; then
  diff -qr "$live/prisma/migrations/$migration" "$stage/prisma/migrations/$migration"
fi
node "$runtime" backup "$backup/database.dump"
pg_restore --list "$backup/database.dump" >/dev/null
cp -a "$live/node_modules/.prisma/client" "$backup/client"
cp -a "$live/prisma/schema.prisma" "$backup/schema.prisma"
cp -a "$live/.deployed-revision" "$backup/revision"
(cd "$stage/patch" && find . -type f) > "$backup/paths"
mkdir -p "$backup/bot"
while IFS= read -r p; do
  if test -e "$live/$p"; then (cd "$live" && cp -a --parents "$p" "$backup/bot"); fi
done < "$backup/paths"
unitdir=/etc/systemd/system/vernatun-bot.service.d
dropin="$unitdir/40-family-invites.conf"
if [[ -f "$dropin" ]]; then cp -p "$dropin" "$backup/family.conf"; fi
new="$app/releases/$revision"
if [[ -e "$new" ]]; then new=$(mktemp -d "$app/releases/$revision-XXXXXXXX"); fi
mv -T "$stage/app" "$new"; chmod -R a+rX "$new"
switch_app() { ln -s "$1" "$stage/link"; mv -Tf "$stage/link" "$app/current"; }
rollback() {
  rc=$?; trap - ERR; set +e
  systemctl stop vernatun-bot
  while IFS= read -r p; do
    if test -f "$backup/bot/$p"; then cp -a "$backup/bot/$p" "$live/$p"; else rm -f "$live/$p"; fi
  done < "$backup/paths"
  rm -rf "$live/node_modules/.prisma/client"
  cp -a "$backup/client" "$live/node_modules/.prisma/client"
  cp -a "$backup/schema.prisma" "$live/prisma/schema.prisma"
  cp -a "$backup/revision" "$live/.deployed-revision"
  if [[ -f "$backup/family.conf" ]]; then cp -p "$backup/family.conf" "$dropin"; else rm -f "$dropin"; fi
  systemctl daemon-reload
  switch_app "$prev"; systemctl restart vernatun-miniapp
  systemctl start vernatun-bot
  exit "$rc"
}
trap rollback ERR
install -Dm644 "$stage/prisma/migrations/$migration/migration.sql" "$live/prisma/migrations/$migration/migration.sql"
node "$runtime" migrate "$stage/prisma/schema.prisma"
systemctl stop vernatun-bot
install -m644 "$stage/prisma/schema.prisma" "$live/prisma/schema.prisma"
rm -rf "$live/node_modules/.prisma/client"
cp -a "$stage/client" "$live/node_modules/.prisma/client"
chmod -R a+rX "$live/node_modules/.prisma/client"
install -d -m 755 "$unitdir"
printf '%s\n' '[Service]' 'RuntimeDirectory=vernatun-family' 'RuntimeDirectoryMode=0755' 'Environment=VERNATUN_FAMILY_SOCKET_ENABLED=1' > "$dropin"
chmod 644 "$dropin"
systemctl daemon-reload
rsync -a --no-owner --no-group --omit-dir-times --chmod=D755,F644 "$stage/patch/" "$live/"
switch_app "$new"
systemctl restart vernatun-miniapp
systemctl start vernatun-bot
curl -fsS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:91/club-app/api/health | python3 -c 'import sys,json;assert json.load(sys.stdin)["ok"]'
cd "$live"
node --input-type=module <<'JS'
import {readFileSync} from 'node:fs';
import dotenv from 'dotenv';
import {PrismaClient} from '@prisma/client';
import {refreshCalendar} from './dist/modules/calendar/service.js';
import {upcomingGuestLists} from './dist/modules/calendar/organizer.js';
const env = dotenv.parse(readFileSync('../.env'));
process.env.DATABASE_URL = env.DATABASE_URL;
// Read-only end-to-end probe through the Mini App to the running bot. No invitations sent.
const {createHmac} = await import('node:crypto');
const data = new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:42,first_name:'Probe'})});
const key = createHmac('sha256','WebAppData').update(env.BOT_TOKEN).digest();
data.set('hash',createHmac('sha256',key).update([...data].map(([k,v])=>k+'='+v).join('\n')).digest('hex'));
let reachable = false;
for (let attempt=0; attempt<20; attempt++) {
  const result = await fetch('http://127.0.0.1:91/club-app/api/family-invites',{headers:{authorization:'tma '+data}});
  if (result.ok && typeof (await result.json()).subscribed === 'boolean') {reachable=true; break;}
  await new Promise(resolve=>setTimeout(resolve,1000));
}
if (!reachable) throw Error('Family invitation service unavailable');
const db = new PrismaClient();
try {
  await db.calendarLinks.findUnique({where:{id:1}});
  await db.meetingFormatPhoto.count();
  const missingPhoto = await fetch('http://127.0.0.1:91/club-app/api/meeting-photos/00000000-0000-0000-0000-000000000000');
  if (missingPhoto.status !== 404) throw Error('Meeting photo route did not return 404');
  const sync = await refreshCalendar(db, true);
  if (sync.stale) throw Error('Live schedule sync failed');
  const count = await db.event.count({where:{sourceId:{not:null},status:'published',startAt:{gt:new Date()}}});
  const lists = await upcomingGuestLists(db);
  if (!lists.length) throw Error('Missing roster response');
  console.log('Sheet 711315998 synced. Upcoming events:',count,'Private roster rendered.');
} finally { await db.$disconnect(); }
JS
systemctl is-active --quiet vernatun-bot vernatun-miniapp
printf '%s\n' "$revision" > "$live/.deployed-revision"
