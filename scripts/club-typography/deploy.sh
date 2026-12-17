#!/usr/bin/env bash
echo 'Retired. Use the guarded GitHub Actions workflow in scripts/release/README.md.' >&2
exit 2
set -Eeuo pipefail
umask 077
archive=$1; revision=$2
[[ $revision =~ ^[a-f0-9]{40}$ ]]
exec 9>/var/lock/vernatun-bot-deploy.lock
flock -w 90 9
live=/opt/vernatun-bot/bot
app=/opt/vernatun-miniapp
worker=/opt/vernatun-announce/worker.mjs
fonts=/usr/local/share/fonts/vernatun-glanz
prev=$(readlink -e "$app/current")
test -d "$prev/miniapp"; test -f "$worker"
systemctl is-active --quiet vernatun-miniapp vernatun-bot vernatun-announce
stage=$(mktemp -d /opt/.vernatun-fonts-XXXXXXXX)
backup=$(mktemp -d /var/backups/vernatun-fonts-XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
tar xf "$archive" -C "$stage"
mkdir -p "$backup/bot"
(cd "$stage/patch" && find . -type f) > "$backup/paths"
while IFS= read -r p; do if test -e "$live/$p"; then (cd "$live" && cp -a --parents "$p" "$backup/bot"); fi; done < "$backup/paths"
cp -a "$worker" "$backup/worker.mjs"
cp -a "$live/.deployed-revision" "$backup/revision"
if test -d "$fonts"; then cp -a "$fonts" "$backup/fontconfig"; fi
new="$app/releases/$revision"
test ! -e "$new"
mv "$stage/app" "$new"; chmod -R a+rX "$new"
switch_app() { ln -s "$1" "$stage/link"; mv -Tf "$stage/link" "$app/current"; }
idle() {
 node - <<'NODE'
const fs=require("fs"),root="/var/lib/vernatun-announce";
const s=JSON.parse(fs.readFileSync(root+"/worker-status.json"));if(s.busy || !s.ready || Date.now()-s.updatedAt>45000 || ["queue","running"].some(k=>fs.readdirSync(root+"/"+k).some(n=>n.endsWith(".json"))))process.exit(1);
NODE
}
for i in {1..90}; do if idle; then break; fi; sleep 5; done
idle
rollback() {
  rc=$?; trap - ERR; set +e
  systemctl stop vernatun-bot vernatun-announce
  while IFS= read -r p; do if test -f "$backup/bot/$p"; then cp -a "$backup/bot/$p" "$live/$p"; else rm -f "$live/$p"; fi; done < "$backup/paths"
  cp -a "$backup/worker.mjs" "$worker"; cp -a "$backup/revision" "$live/.deployed-revision"
  if test -d "$backup/fontconfig"; then cp -a "$backup/fontconfig/." "$fonts/"; else rm -rf "$fonts"; fi
  fc-cache -f >/dev/null
  switch_app "$prev"; systemctl restart vernatun-miniapp
  systemctl start vernatun-announce vernatun-bot
  echo "Rollback complete; backup $backup"; exit "$rc"
}
trap rollback ERR
systemctl stop vernatun-bot
idle
systemctl stop vernatun-announce
install -d -m755 "$fonts"; install -m644 "$stage"/fontconfig/* "$fonts/"
fc-cache -f "$fonts"; test "$(fc-match -f '%{family}' Glanz)" = Glanz
rsync -a --no-owner --no-group --omit-dir-times --chmod=D755,F644 "$stage/patch/" "$live/"
install -m644 "$stage/patch/scripts/announce-subscription-worker.mjs" "$worker"
switch_app "$new"
systemctl restart vernatun-miniapp
systemctl start vernatun-announce vernatun-bot
for i in {1..20}; do if curl -fsS --max-time 2 http://127.0.0.1:91/club-app/api/health >/dev/null 2>&1; then break; fi; sleep 1; done
curl -fsS https://vernatunspeakclub.com/club-app/api/health | python3 -c 'import sys,json;assert json.load(sys.stdin)["ok"]'
python3 - "$live/resources/fonts/Glanz.otf" <<'PY'
import re,sys,hashlib
from urllib.request import urlopen
from urllib.parse import urljoin
base="https://vernatunspeakclub.com/club-app"
html=urlopen(base,timeout=15).read().decode()
styles=re.findall(r'href="([^"]+\.css[^"]*)"',html)
files=set()
for s in styles:
 u=urljoin(base,s);css=urlopen(u,timeout=15).read().decode()
 files.update(urljoin(u,v.strip('"\'')) for v in re.findall(r'url\(([^)]*?\.otf)\)',css))
assert any(urlopen(u,timeout=15).read()==open(sys.argv[1],"rb").read() for u in files),"Public font mismatch"
print("Public Glanz exact bytes verified")
PY
systemctl is-active --quiet vernatun-miniapp vernatun-bot vernatun-announce
pid=$(systemctl show vernatun-bot -p MainPID --value); sleep 5; test "$pid" = "$(systemctl show vernatun-bot -p MainPID --value)"
printf '%s\n' "$revision" > "$live/.deployed-revision"
trap - ERR
cd "$live"
node <<'NODE'
(async()=>{const cfg=require("dotenv").parse(require("fs").readFileSync("../.env"));const {createTelegramProxyAgent}=await import("./dist/telegram/proxy.js"); const agent=createTelegramProxyAgent(cfg.TELEGRAM_PROXY_URL);try{const tg=new (require("telegraf").Telegram)(cfg.BOT_TOKEN,{agent});const me=await tg.getMe();console.log("Bot name:",me.username,"has_main_web_app:",me.has_main_web_app===true);console.log("Menu type:",(await tg.getChatMenuButton()).type);}finally{agent?.destroy()}})().catch(()=>console.log("Telegram metadata unavailable"))
NODE
