#!/usr/bin/env bash
set -Eeuo pipefail
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
(cd bot && npm ci --no-audit --no-fund && npm run build && node scripts/announce-worker-selftest.mjs)
(cd miniapp && npm ci --no-audit --no-fund && npm run lint && npm test && NEXT_PUBLIC_BASE_PATH=/club-app npm run build)
mkdir -p "$out/app" "$out/patch" "$out/fontconfig"
cp -a miniapp/.next/standalone/. "$out/app/"
cp -a miniapp/.next/static "$out/app/miniapp/.next/static"
cp -a miniapp/public "$out/app/miniapp/public"
mkdir -p "$out/app/miniapp/node_modules/.prisma"
cp -a miniapp/node_modules/.prisma/client "$out/app/miniapp/node_modules/.prisma/"
for p in src/modules/shared/announceFont.ts src/modules/preflightPoster/{renderAnnouncePoster,renderAiAnnouncePhoto,registerPreflightPoster}.ts src/modules/vocabRenderer/renderSubscriptionVocabCard.ts src/llm/lessonPosterImage.ts; do
  install -Dm644 "bot/$p" "$out/patch/$p"
  compiled="dist/${p#src/}"; for ext in js js.map d.ts d.ts.map; do install -Dm644 "bot/${compiled%.ts}.$ext" "$out/patch/${compiled%.ts}.$ext"; done
done
for p in bot/resources/fonts/Glanz* bot/scripts/{announce-subscription-worker.mjs,announce-worker-selftest.mjs,announce-poster-review-selftest.ts}; do install -Dm644 "$p" "$out/patch/${p#bot/}"; done
cp bot/resources/fonts/{Glanz.otf,Glanz-Italic.otf,NotoSansArmenian.ttf} "$out/fontconfig/"
tar czf miniapp-release.tgz -C "$out" app patch fontconfig
