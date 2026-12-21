#!/usr/bin/env bash
set -euo pipefail
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
if [[ $1 == miniapp ]]; then
  tar -xzf miniapp-release.tgz -C "$stage" app
  modules=(modules/calendar/service)
else
  install -m644 bot/scripts/announce-subscription-worker.mjs "$stage/worker.mjs"
  modules=(modules/preflightPoster/registerPreflightPoster modules/preflightPoster/meetingDiscussion modules/preflightPoster/registerMeetingQuestions organizer/creatorConversation content/articleAnnouncements content/articleDesk content/articleRich modules/broadcaster/lastMeetingAnnounce modules/preflightPoster/publishApproved help/familyMenu modules/vocabRenderer/registerVocabRenderer)
  install -Dm644 -t "$stage/editorial" scripts/articles/{desk,produce}.py
fi
for module in "${modules[@]}"; do
  for file in "src/$module.ts" "dist/$module".{js,js.map,d.ts,d.ts.map}; do
    install -Dm644 "bot/$file" "$stage/$file"
  done
done
sha256sum bot/package-lock.json | cut -c1-64 > "$stage/lock.sha256"
tar --dereference -czf release.tgz -C "$stage" .
