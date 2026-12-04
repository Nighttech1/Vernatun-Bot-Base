#!/usr/bin/env bash
set -Eeuo pipefail
out=$(mktemp -d)
# The deployed bot predates unrelated growth and article changes on bot-code.
base=33bf764573ccae841c4367630692aa7c284ddcb3
git cat-file -e "$base^{commit}" 2>/dev/null || git fetch --no-tags origin "$base"
cp bot/prisma/schema.prisma "$out/branch-schema.prisma"
trap 'cp "$out/branch-schema.prisma" bot/prisma/schema.prisma; rm -rf "$out"' EXIT
[[ "$DATABASE_URL" == postgresql://vern@127.0.0.1:5432/calendar_test ]]
(cd bot && npm ci --no-audit --no-fund && npm run build && node --import tsx scripts/family-subscription-selftest.ts && npx prisma db push --skip-generate && node --import tsx scripts/calendar-postgres-test.ts)
mkdir -p "$out/prisma"
git archive "$base" bot/prisma | tar -x -C "$out/prisma" --strip-components=2
cp "$out/prisma/schema.prisma" "$out/base-schema.prisma"
cp -a "$out/prisma/migrations" "$out/base-migrations"
# Apply only the schema extension shipped with this release.
python3 - "$out" <<'PYSCHEMA'
from pathlib import Path
import sys
root = Path(sys.argv[1])
old = (root / "base-schema.prisma").read_text()
new = (root / "branch-schema.prisma").read_text()
cover = next(line for line in old.splitlines() if line.lstrip().startswith("coverImageUrl "))
chat = next(line for line in new.splitlines() if line.lstrip().startswith("meetingChatUrl "))
links = new[new.index("model CalendarLinks {"):new.index("model CalendarSync {")]
schema = old.replace(cover, cover + "\n" + chat, 1).replace("model CalendarSync {", links + "model CalendarSync {", 1)
(root / "prisma/schema.prisma").write_text(schema)
PYSCHEMA
cp -a bot/prisma/migrations/20261204130000_calendar_links "$out/prisma/migrations/"
cp "$out/prisma/schema.prisma" bot/prisma/schema.prisma
(cd bot && npx prisma generate)
cp -a bot/node_modules/.prisma/client "$out/client"
printf '%s\n' "$base" > "$out/base"
(cd miniapp && npm ci --no-audit --no-fund && npm run lint && npm test && NEXT_PUBLIC_BASE_PATH=/club-app npm run build)
mkdir -p "$out/app" "$out/patch"
cp -a miniapp/.next/standalone/. "$out/app/"
cp -a miniapp/.next/static "$out/app/miniapp/.next/static"
cp -a miniapp/public "$out/app/miniapp/public"
mkdir -p "$out/app/miniapp/node_modules/.prisma"
cp -a miniapp/node_modules/.prisma/client "$out/app/miniapp/node_modules/.prisma/"
for p in src/modules/calendar/organizer.ts src/modules/schedule/planner.ts; do
  install -Dm644 "bot/$p" "$out/patch/$p"
  compiled="dist/${p#src/}"; for ext in js js.map d.ts d.ts.map; do install -Dm644 "bot/${compiled%.ts}.$ext" "$out/patch/${compiled%.ts}.$ext"; done
done
tar czf miniapp-release.tgz -C "$out" app patch client prisma base base-schema.prisma base-migrations
