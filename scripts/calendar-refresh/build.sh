#!/usr/bin/env bash
set -Eeuo pipefail
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
[[ "$DATABASE_URL" == postgresql://vern@127.0.0.1:5432/calendar_test ]]
(cd bot && npm ci --no-audit --no-fund && npm run build && node --import tsx scripts/family-subscription-selftest.ts && npx prisma db push --skip-generate && node --import tsx scripts/calendar-postgres-test.ts)
(cd miniapp && npm ci --no-audit --no-fund && npm run lint && npm test && NEXT_PUBLIC_BASE_PATH=/club-app npm run build)
mkdir -p "$out/app" "$out/patch"
cp -a miniapp/.next/standalone/. "$out/app/"
cp -a miniapp/.next/static "$out/app/miniapp/.next/static"
cp -a miniapp/public "$out/app/miniapp/public"
mkdir -p "$out/app/miniapp/node_modules/.prisma"
cp -a miniapp/node_modules/.prisma/client "$out/app/miniapp/node_modules/.prisma/"
for p in src/index.ts src/help/{familyMenu,registerHelpCommand}.ts src/modules/calendar/{telegramInit,organizer,service}.ts src/modules/broadcaster/{familySubscription,registerBroadcaster,lastMeetingAnnounce}.ts; do
  install -Dm644 "bot/$p" "$out/patch/$p"
  compiled="dist/${p#src/}"; for ext in js js.map d.ts d.ts.map; do install -Dm644 "bot/${compiled%.ts}.$ext" "$out/patch/${compiled%.ts}.$ext"; done
done
tar czf miniapp-release.tgz -C "$out" app patch
