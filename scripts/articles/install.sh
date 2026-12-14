#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
base=/opt/vernatun-editorial
spool=/var/lib/vernatun-articles
jobs=/var/lib/vernatun-article-jobs
install -d -m755 "$base"
groupadd --system -f vernatun-articles
groupadd --system -f vernatun-editorial
test "$(stat -c %U:%G "$spool")" = vernatun-bot:vernatun-articles
test ! -L "$spool"
install -d -o vernatun-announce -g vernatun-editorial -m2750 "$jobs"
dest="$(mktemp -d "$base/release-XXXXXXXX")"
chmod 755 "$dest"
install -m644 desk.py produce.py syndicate.py "$dest/"
# Only transport settings for the existing subscription. No bot or database credentials.
python3 - "$dest/env" <<'PY'
import subprocess,shlex,sys,os
s=subprocess.check_output(['systemctl','show','vernatun-announce','-p','Environment','--value'],text=True)
with open(sys.argv[1],'w') as out:
 os.fchmod(out.fileno(),0o600)
 for entry in shlex.split(s):
  k,_,v=entry.partition('=')
  if k in ['HTTP_PROXY','HTTPS_PROXY','NO_PROXY','ALL_PROXY','CODEX_HOME','VERNATUN_CODEX_BIN','SSL_CERT_FILE','SSL_CERT_DIR'] and not any(c in v for c in "'\n\r"):
   out.write(k+"='"+v+"'\n")
PY
cd "$base"
for name in import author; do
  user=vernatun-bot
  app=desk.py
  interval=35s
  extra=''
  rw="$spool"
  if [ "$name" = author ]; then
    user=vernatun-announce
    app=produce.py
    interval=60s
    extra="EnvironmentFile=$base/current/env"
    rw="$jobs /var/lib/vernatun-announce/codex-home"
  fi
  cat >"$dest/$name.service" <<UNIT
[Unit]
Description=Vernatun article $name
After=network-online.target
[Service]
Type=oneshot
User=$user
SupplementaryGroups=vernatun-editorial vernatun-articles
WorkingDirectory=$base/current
$extra
ExecStart=/usr/bin/python3 -Bu $base/current/$app
TimeoutStartSec=80min
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
RestrictSUIDSGID=true
ReadWritePaths=$rw
UMask=0027
UNIT
  cat >"$dest/$name.timer" <<UNIT
[Unit]
Description=Vernatun article $name timer
[Timer]
OnBootSec=40s
OnUnitInactiveSec=$interval
AccuracySec=3s
[Install]
WantedBy=timers.target
UNIT
done
old=$(readlink current || true)
rollback(){
  trap - ERR
  set +e
  systemctl disable --now vernatun-article-{author,import}.timer
  if test -n "$old"; then
    ln -sfn "$old" current
    for n in author import; do for ext in timer service; do
      install -m644 "current/$n.$ext" "/etc/systemd/system/vernatun-article-$n.$ext"
    done; done
    systemctl daemon-reload
    systemctl enable --now vernatun-article-{import,author}.timer
  fi
  exit 1
}
trap rollback ERR
ln -sfn "$dest" current
for n in author import; do for ext in timer service; do
  install -m644 "current/$n.$ext" "/etc/systemd/system/vernatun-article-$n.$ext"
done; done
systemctl daemon-reload
systemctl start vernatun-article-import.service
systemctl enable --now vernatun-article-{import,author}.timer
systemctl is-active vernatun-article-import.timer vernatun-article-author.timer
trap - ERR
echo EDITORIAL_INSTALLED
journalctl -u vernatun-article-import -n 10 -o cat | grep -E '^(SHEET_|ARTICLE_ERROR|REVIEW_READY)' || true
echo "INBOX $(find "$spool" -name meta.json | wc -l)"
