#!/usr/bin/env bash
echo 'Retired. Use the guarded GitHub Actions workflow in scripts/release/README.md.' >&2
exit 2
set -Eeuo pipefail
umask 077
archive=$1
revision=$2
[[ $revision =~ ^[a-f0-9]{40}$ ]]
live=/opt/vernatun-bot/bot
root=/opt/vernatun-miniapp
backup=$(mktemp -d /var/backups/vernatun-miniapp-XXXXXXXX)
work=$(mktemp -d /opt/.vernatun-miniapp-XXXXXXXX)
site=$(readlink -f /etc/nginx/sites-enabled/vernatun-web.conf)
unit=/etc/systemd/system/vernatun-miniapp.service
drop=/etc/systemd/system/vernatun-bot.service.d/calendar-miniapp.conf
public=https://vernatunspeakclub.com/club-app
runtime="$(dirname "$0")/runtime.cjs"
exec 9>/var/lock/vernatun-bot-deploy.lock
flock -w 45 9
trap 'rm -rf -- "$work"' EXIT
tar xzf "$archive" -C "$work"
test "$(cat "$live/.deployed-revision")" = "$(cat "$work/base")"
test -z "$(ss -H -ltn 'sport = :91')"
test ! -e "$unit" && test ! -e "$drop"
test ! -e /etc/vernatun-miniapp.env
test ! -e "$root/current"
systemctl is-active --quiet nginx vernatun-bot
test -s "$site"
nginx -t
for engine in "$work"/client/libquery_engine-*.so.node; do test -s "$live/node_modules/.prisma/client/${engine##*/}"; done
python3 - "$live/prisma/migrations" "$work/prisma/migrations" <<'PY'
import sys
from pathlib import Path
old,new=(Path(x) for x in sys.argv[1:])
def files(base):
    return {p.parent.name:p.read_text() for p in base.glob('*/migration.sql')}
a,b=files(old),files(new)
assert set(b)-set(a)=={'20261123160000_calendar'} and all(b.get(k)==v for k,v in a.items()), 'Unexpected migration delta'
PY
node "$runtime" history "$work/prisma/migrations"
cp -a "$site" "$backup/nginx.conf"
cp -a "$live/.deployed-revision" "$backup/bot-revision"
node "$runtime" save-menu "$backup/menu.json"
node "$runtime" backup "$backup/database.dump"
pg_restore --list "$backup/database.dump" >/dev/null
echo "Verified database backup and existing migrations"
node "$runtime" env "$work/miniapp.env"
python3 - "$site" "$work/nginx-site" <<'PY'
from pathlib import Path
import re,sys
p,out=map(Path,sys.argv[1:]);src=p.read_text()
assert '/club-app' not in src
candidates=[]
for block in re.finditer(r'(?ms)^\s*server\s*\{.*?(?=^\s*server\s*\{|\Z)',src):
    body=block.group()
    name=re.search(r'(?m)^\s*server_name\s+vernatunspeakclub\.com\s*;',body)
    if name and re.search(r'(?m)^\s*listen\s+(?:\[::\]:)?443\s+ssl\b',body):
        candidates.append(block.start()+name.end())
assert len(candidates)==1, 'Could not match one HTTPS host'
locs=''
for loc in ('= /club-app','^~ /club-app/'):
    locs+='\n location '+loc+' {\n  proxy_pass http://127.0.0.1:91;\n  proxy_http_version 1.1;\n  proxy_set_header Host $host;\n  proxy_set_header X-Forwarded-Proto $scheme;\n  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n }'
i=candidates[0];out.write_text(src[:i]+locs+src[i:])
PY
mkdir -p "$backup/bot"
(cd "$work/patch" && find . -type f) >"$backup/paths"
while IFS= read -r p; do
  if [[ -e "$live/$p" ]]; then (cd "$live" && cp -a --parents "$p" "$backup/bot"); fi
done < "$backup/paths"
cp -a "$live/node_modules/.prisma/client" "$backup/client"
web=0; nginx_changed=0; bot=0
rollback() {
  rc=$?; trap - ERR; set +e
  echo "Deployment interrupted on line $1; restoring services"
  if ((bot)); then
    systemctl stop vernatun-bot
    while IFS= read -r p; do
      if [[ -f "$backup/bot/$p" ]]; then cp -a "$backup/bot/$p" "$live/$p"; else rm -f "$live/$p"; fi
    done < "$backup/paths"
    rm -rf "$live/node_modules/.prisma/client"
    cp -a "$backup/client" "$live/node_modules/.prisma/client"
    cp -a "$backup/bot-revision" "$live/.deployed-revision"
    rm -f "$drop"; systemctl daemon-reload; systemctl start vernatun-bot
    node "$runtime" restore-menu "$backup/menu.json"
  fi
  if ((nginx_changed)); then cp -a "$backup/nginx.conf" "$site"; nginx -t && systemctl reload nginx; fi
  if ((web)); then
    systemctl disable --now vernatun-miniapp >/dev/null 2>&1
    rm -f "$unit" /etc/vernatun-miniapp.env "$root/current"; systemctl daemon-reload
  fi
  echo "Backup: $backup"
  exit "$rc"
}
trap 'rollback "$LINENO"' ERR
install -d -m755 "$root" "$root/releases"
dest="$root/releases/$revision"
test ! -e "$dest"
mv "$work/app" "$dest"; chmod -R a+rX "$dest"
web=1
ln -s "$dest" "$root/current"
install -m600 "$work/miniapp.env" /etc/vernatun-miniapp.env
install -m644 "$(dirname "$0")/miniapp.service" "$unit"
systemctl daemon-reload
systemctl enable --now vernatun-miniapp
for i in {1..20}; do if curl -fsS --max-time 2 http://127.0.0.1:91/club-app/api/health >/dev/null 2>&1; then break; fi; sleep 1; done
curl -fsS http://127.0.0.1:91/club-app/api/health | python3 -c 'import json,sys; assert json.load(sys.stdin)["ok"]'
test "$(ss -H -ltn 'sport = :91' | awk '{print $4}')" = '127.0.0.1:91'
node "$runtime" migrate "$work/prisma/schema.prisma"
nginx_changed=1
cat "$work/nginx-site" > "$site"; nginx -t && systemctl reload nginx
# Nginx reload signals the master; previous workers may still serve the old route briefly.
for attempt in {1..15}; do
  if curl -fsS --max-time 4 "$public/api/health" > "$work/health.json" 2>/dev/null; then break; fi
  sleep 1
done
cat "$work/health.json" | python3 -c 'import sys,json; assert json.load(sys.stdin)["ok"]'
curl -fsS "$public" > "$work/page"
grep -q '/club-app/_next' "$work/page"
asset=$(python3 -c 'from html.parser import HTMLParser
import sys
class Scripts(HTMLParser):
 def handle_starttag(self,t,a):
  d=dict(a)
  if t=="script" and d.get("src","").startswith("/club-app/_next/") and not self.url: self.url=d["src"]
p=Scripts(); p.url=None; p.feed(open(sys.argv[1]).read()); assert p.url; print(p.url)' "$work/page")
curl -fsS -o /dev/null "https://vernatunspeakclub.com$asset"
curl -fsS -o /dev/null "$public/club/emblem.webp"
test "$(curl -s -o /dev/null -w '%{http_code}' "$public/api/calendar")" = 401
echo "HTTPS app, assets, auth and loopback binding verified"
bot=1
systemctl stop vernatun-bot
rsync -a --no-owner --no-group --omit-dir-times --chmod=D755,F644 "$work/patch/" "$live/"
rm -rf "$live/node_modules/.prisma/client"
cp -a "$work/client" "$live/node_modules/.prisma/client"; chmod -R a+rX "$live/node_modules/.prisma/client"
install -d -m755 "$(dirname "$drop")"
printf '[Service]\nEnvironment=VERNATUN_MINIAPP_URL=%s\n' "$public" > "$drop"; chmod 644 "$drop"
systemctl daemon-reload
systemctl start vernatun-bot
pid=$(systemctl show vernatun-bot -p MainPID --value)
test "$pid" -gt 1
node "$runtime" configure-menu
sleep 5
test "$(systemctl show vernatun-bot -p MainPID --value)" = "$pid"
systemctl is-active --quiet vernatun-bot
node "$runtime" calendar
printf '%s\n' "$revision" > "$live/.deployed-revision"
# The HTTPS service, calendar and bot are independent of Telegram menu propagation.
# Preserve the live release while reporting that external status separately.
for delay in 1 2 4 8 12; do
  if node "$runtime" verify-menu; then break; fi
  sleep "$delay"
done
echo "LIVE_RELEASE_OK $revision backup=$backup"
