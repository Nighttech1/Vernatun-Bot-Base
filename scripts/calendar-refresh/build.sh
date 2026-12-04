#!/usr/bin/env bash
set -Eeuo pipefail
out=$(mktemp -d)
# The deployed bot predates unrelated growth and article changes on bot-code.
schema_base=33bf764573ccae841c4367630692aa7c284ddcb3
base=d4869f3ff7a8dd4f9493ec5ad7af0943a5f4170f
git cat-file -e "$schema_base^{commit}" 2>/dev/null || git fetch --no-tags origin "$schema_base"
cp bot/prisma/schema.prisma "$out/branch-schema.prisma"
trap 'cp "$out/branch-schema.prisma" bot/prisma/schema.prisma; rm -rf "$out"' EXIT
[[ "$DATABASE_URL" == postgresql://vern@127.0.0.1:5432/calendar_test ]]
(cd bot && npm ci --no-audit --no-fund && npm run build && node --import tsx scripts/family-subscription-selftest.ts && npm run schedule:selftest && npx prisma db push --skip-generate && node --import tsx scripts/calendar-postgres-test.ts)
mkdir -p "$out/prisma"
git archive "$schema_base" bot/prisma | tar -x -C "$out/prisma" --strip-components=2
cp -a bot/prisma/migrations/20261204130000_calendar_links "$out/prisma/migrations/"
cp -a "$out/prisma/migrations" "$out/base-migrations"
# Reconstruct the current live schema, then add the gallery model.
python3 - "$out" <<'PYSCHEMA'
from pathlib import Path
import sys
root = Path(sys.argv[1])
old = (root / "prisma/schema.prisma").read_text()
new = (root / "branch-schema.prisma").read_text()
cover = next(line for line in old.splitlines() if line.lstrip().startswith("coverImageUrl "))
chat = next(line for line in new.splitlines() if line.lstrip().startswith("meetingChatUrl "))
links = new[new.index("model CalendarLinks {"):new.index("model MeetingFormatPhoto {")]
photos = new[new.index("model MeetingFormatPhoto {"):new.index("model CalendarSync {")]
schema = old.replace(cover, cover + "\n" + chat, 1).replace("model CalendarSync {", links + "model CalendarSync {", 1)
(root / "base-schema.prisma").write_text(schema)
(root / "prisma/schema.prisma").write_text(schema.replace("model CalendarSync {", photos + "model CalendarSync {", 1))
PYSCHEMA
cp -a bot/prisma/migrations/20261204180000_meeting_format_photos "$out/prisma/migrations/"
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
for p in src/modules/calendar/meetingFormats.ts src/modules/calendar/registerMeetingFormatPhotos.ts \
  src/help/familyMenu.ts src/modules/schedule/registerSchedule.ts src/modules/schedule/planner.ts; do
  install -Dm644 "bot/$p" "$out/patch/$p"
  compiled="dist/${p#src/}"; for ext in js js.map d.ts d.ts.map; do install -Dm644 "bot/${compiled%.ts}.$ext" "$out/patch/${compiled%.ts}.$ext"; done
done
tar czf miniapp-release.tgz -C "$out" app patch client prisma base base-schema.prisma base-migrations
