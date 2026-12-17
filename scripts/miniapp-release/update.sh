#!/usr/bin/env bash
echo 'Retired. Use the guarded GitHub Actions workflow in scripts/release/README.md.' >&2
exit 2
set -Eeuo pipefail
umask 077
archive=$1
revision=$2
[[ $revision =~ ^[a-f0-9]{40}$ ]]

exec 9>/var/lock/vernatun-bot-deploy.lock
flock -w 90 9
root=/opt/vernatun-miniapp
previous=$(readlink -e "$root/current")
release="$root/releases/$revision"
bot=/opt/vernatun-bot/bot
app=http://127.0.0.1:91/club-app
test -s "$previous/miniapp/server.js"
systemctl is-active --quiet vernatun-miniapp

if [[ $previous == "$release" ]]; then
  curl -fsS --max-time 5 "$app/api/health"
  exit 0
fi

stage=$(mktemp -d /opt/.vernatun-miniapp-update-XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
tar -xzf "$archive" -C "$stage"
test -s "$stage/app/miniapp/server.js"
test -d "$stage/app/miniapp/.next/static"
test -d "$stage/app/miniapp/node_modules/.prisma/client"
reader_paths=(src/modules/calendar/service.ts dist/modules/calendar/service.js)
mkdir "$stage/previous-bot"
reader_update=0
for path in "${reader_paths[@]}"; do
  test -s "$stage/bot/$path"
  cmp -s "$bot/$path" "$stage/bot/$path" || reader_update=1
  (cd "$bot" && cp --parents -p "$path" "$stage/previous-bot")
done

if [[ -e $release ]]; then
  release=$(mktemp -d "$root/releases/$revision-XXXXXXXX")
fi
mv -T "$stage/app" "$release"
chmod -R a+rX "$release"

switch_release() {
  ln -s "$1" "$stage/current"
  mv -Tf "$stage/current" "$root/current"
}

rollback() {
  status=$?
  trap - ERR
  switch_release "$previous"
  systemctl restart vernatun-miniapp
  if ((reader_update)); then
    for path in "${reader_paths[@]}"; do cp -p "$stage/previous-bot/$path" "$bot/$path"; done
    systemctl restart vernatun-bot
  fi
  exit "$status"
}

switch_release "$release"
trap rollback ERR
if ((reader_update)); then
  for path in "${reader_paths[@]}"; do
    install -m 644 "$stage/bot/$path" "$bot/$path.new"
    mv -f "$bot/$path.new" "$bot/$path"
  done
  systemctl restart vernatun-bot
fi
systemctl restart vernatun-miniapp
curl -fsS --retry 10 --retry-connrefused --retry-delay 1 --max-time 4 "$app/api/health" |
  python3 -c 'import json,sys; assert json.load(sys.stdin)["ok"] is True'
curl -fsS --max-time 5 "$app" | python3 -c '
import re, sys
from urllib.request import urlopen

origin = "http://127.0.0.1:91"
styles = re.findall(r"""href=(?:"|\x27)(/club-app/_next/[^"\x27]+\.css)(?:"|\x27)""", sys.stdin.read())
assert styles, "Mini App CSS links missing"
for path in styles:
    with urlopen(origin + path, timeout=5) as response:
        assert response.read(), f"Empty stylesheet: {path}"
'
test "$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$app/api/calendar")" = 401
systemctl is-active --quiet vernatun-bot vernatun-miniapp
trap - ERR
echo "Mini App release active: $release"
