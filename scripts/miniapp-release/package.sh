#!/usr/bin/env bash
set -Eeuo pipefail
# Base bot revision verified by the host preflight. The package contains just this bot delta.
base=e71bccccb5a88d74d6260e00843d6ad35dc8d0d7
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
mkdir -p "$out/app" "$out/patch"
(cd bot && npm ci --no-audit --no-fund && npm run build)
(cd miniapp && npm ci --no-audit --no-fund && npm run lint && npm test && NEXT_PUBLIC_BASE_PATH=/club-app npm run build)
cp -a miniapp/.next/standalone/. "$out/app/"
test -s "$out/app/miniapp/server.js"
cp -a miniapp/.next/static "$out/app/miniapp/.next/static"
cp -a miniapp/public "$out/app/miniapp/public"
# Keep the query engine available to the bundled Next server and to the production bot.
mkdir -p "$out/app/miniapp/node_modules/.prisma"
cp -a miniapp/node_modules/.prisma/client "$out/app/miniapp/node_modules/.prisma/"
cp -a bot/node_modules/.prisma/client "$out/client"
git diff --exit-code "$base" HEAD -- bot/package.json bot/package-lock.json
git diff --name-only --diff-filter=D "$base" HEAD -- bot/src bot/scripts bot/prisma > "$out/deletions"
test ! -s "$out/deletions"
git diff --name-only --diff-filter=AM "$base" HEAD -- bot/src bot/scripts bot/prisma | while read -r path; do
  localpath=${path#bot/}
  install -Dm644 "$path" "$out/patch/$localpath"
  if [[ $localpath == src/*.ts ]]; then
    compiled="dist/${localpath#src/}"
    for ext in js js.map d.ts d.ts.map; do
      install -Dm644 "bot/${compiled%.ts}.$ext" "$out/patch/${compiled%.ts}.$ext"
    done
  fi
done
cp -a bot/prisma "$out/prisma"
echo "$base" > "$out/base"
tar czf miniapp-release.tgz -C "$out" app patch client prisma base
