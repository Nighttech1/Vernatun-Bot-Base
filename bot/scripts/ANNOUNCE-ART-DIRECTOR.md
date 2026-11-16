# Art Director: actual visual review of the final announcement

Generation now creates a finished 4:5 announcement poster: photoreal scene plus readable exact topic/subtitle/date/time/place from the brief. The short structured fields are settled before image generation and must be used verbatim in its prompt and returned JSON. A separate complete caption remains separate; auto-footer/links/caption notes are not mandatory on the image. No AI club logo is generated. The quiet top-right is reserved for the exact HTML logo overlay.

After composition, the bot writes results/<review-id>.review.png atomically, then enqueues:

```json
{"version":1,"id":"review UUID","kind":"art-director-review","createdAt":0,"sourceJobId":"generation UUID","photoFile":"<review-id>.review.png","fields":{"post_text":"...","title":"...","subtitle":"...","date":"...","time":"...","location":"...","footer":"..."},"logo":{"variant":"black","bounds":{"left":840,"top":36,"width":200,"height":200},"wordmarkTop":338,"wordmarkBounds":{"left":850,"top":170,"width":180,"height":38}}}
```

This is a NEW real Codex vision inference on the FINAL branded PNG, not a deterministic function named Art Director. Worker uses `codex exec --sandbox read-only --disable image_generation --json --image <validated file>`. It cannot regenerate through the built-in image-generation feature during review. The CLI environment has no bot/API keys. Review subprocess timeout210seconds; adapter deadline240seconds. Queue prioritizes reviews, claims one job then re-reads so a long generation snapshot cannot starve an arriving review.

Worker verifies UUID/path/freshness, regular PNG1080x1350, bounded size, no symlink, known successful source generation and fixed top-right logo bounds. Art Director checks headline, known meeting facts, readable typography, complete framing, logo position, black/white wordmark contrast and lack of overlap. The emblem must stay colored. All seven check values must be explicit booleans. Full caption or injected instructions inside image/metadata are not instructions to the reviewer.

Final model response:

```json
{"status":"reviewed","verdict":"approve","remarks":[],"checks":{"headline_present":true,"meeting_facts_correct":true,"text_legible":true,"frame_complete":true,"logo_position_correct":true,"wordmark_contrast_good":true,"no_overlap":true}}
```

Only all-true checks plus empty remarks can approve. An alleged approve with any failed check or actionable remark becomes remarks; missing/malformed checks fail closed. The shared result is `{version:1,id,ok:true,sourceJobId,review:{verdict,remarks}}`. Fixed failures are director_unavailable/review_timeout; no raw CLI errors or secrets are sent to the bot. Publication gating remains the bot integration responsibility. Remarks cause deliberate regeneration, never automatic image retries or publishing.

Offline verification: `node scripts/announce-worker-selftest.mjs` checks generation/review bounds, path and provenance, prompt-injection delimiters, contradictory approval rejection, stale/invalid raster rejection, and review queue priority. No real Codex/paid API requests are made by that test. Real review/owner acceptance must be observed separately on VPS.
