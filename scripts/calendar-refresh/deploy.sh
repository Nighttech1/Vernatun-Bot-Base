#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
archive=$1; revision=$2; expected=$3
[[ $revision =~ ^[a-f0-9]{40}$ && $expected =~ ^[a-f0-9]{40}$ ]]
exec 9>/var/lock/vernatun-bot-deploy.lock
flock -w 90 9
live=/opt/vernatun-bot/bot
app=/opt/vernatun-miniapp
prev=$(readlink -e "$app/current")
test -d "$prev/miniapp"
test "$(cat "$live/.deployed-revision")" = "$expected"
systemctl is-active --quiet vernatun-miniapp vernatun-bot
stage=$(mktemp -d /opt/.vernatun-calendar-XXXXXXXX)
backup=$(mktemp -d /var/backups/vernatun-calendar-XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
tar xf "$archive" -C "$stage"
(cd "$stage/patch" && find . -type f) > "$backup/paths"
mkdir -p "$backup/bot"
while IFS= read -r p; do
  if test -e "$live/$p"; then (cd "$live" && cp -a --parents "$p" "$backup/bot"); fi
done < "$backup/paths"
new="$app/releases/$revision"
test ! -e "$new"
mv "$stage/app" "$new"; chmod -R a+rX "$new"
switch_app() { ln -s "$1" "$stage/link"; mv -Tf "$stage/link" "$app/current"; }
rollback() {
  rc=$?; trap - ERR; set +e
  systemctl stop vernatun-bot
  while IFS= read -r p; do
    if test -f "$backup/bot/$p"; then cp -a "$backup/bot/$p" "$live/$p"; else rm -f "$live/$p"; fi
  done < "$backup/paths"
  switch_app "$prev"; systemctl restart vernatun-miniapp
  systemctl start vernatun-bot
  exit "$rc"
}
trap rollback ERR
systemctl stop vernatun-bot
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
process.env.DATABASE_URL = dotenv.parse(readFileSync('../.env')).DATABASE_URL;
const db = new PrismaClient();
try {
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
