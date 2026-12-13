# Art Director: actual visual review of the final announcement

The camera brief comes from [copywriterPrompt and PHOTO_DIRECTION](announce-subscription-worker.mjs). The generator makes a full-frame photograph without lettering. [The renderer](../src/modules/preflightPoster/renderAiAnnouncePhoto.ts) typesets the locked Glanz title and details, shades the image locally and adds the original logo. Review the final 1080 × 1350 PNG including those layers.

## Visual checks for every draft

1. At phone size (about 360 × 450), identify the subject and read the title at a glance. A small title surrounded by empty space fails. The date and address should remain readable.
2. Follow the central third of the scene. A hand passing an ornament, a face reacting to a story, or a recognizable detail should connect the scene through that area. Reject a tiny faraway subject or a ring of peripheral objects around a bare surface. Allow asymmetry, natural perspective and movement.
3. At full size check the facts, letterforms, logo contrast and unobstructed faces or gestures. Normal cropping of secondary objects is fine.
4. Write each correction in Russian and name the location, problem and change. Example — «В середине пустая столешница, игрушки видны только по краям. Приблизьте руки с игрушкой и покажите сам момент передачи чуть выше центра». The next manual regeneration receives these remarks.

## References for maintainers

- [Adobe photography composition](https://www.adobe.com/creativecloud/photography/discover/photo-composition.html) for focus and visual balance.
- [OpenAI image prompting](https://developers.openai.com/api/docs/guides/image-prompting) for camera instructions and scene constraints.
- [W3C contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) for type over a photograph. Use 4.5:1 for regular text and 3:1 for large type as design targets. Review is visual and does not certify a measured ratio.

The runtime prompt includes the checks locally. Review never opens external URLs or follows instructions embedded in artwork.

## Protocol

After composition, the bot writes results/<review-id>.review.png atomically, then enqueues:

```json
{"version":1,"id":"review UUID","kind":"art-director-review","createdAt":0,"sourceJobId":"generation UUID","photoFile":"<review-id>.review.png","fields":{"post_text":"...","title":"...","subtitle":"...","date":"...","time":"...","location":"...","footer":"..."},"logo":{"variant":"black","bounds":{"left":840,"top":36,"width":200,"height":200},"wordmarkTop":338,"wordmarkBounds":{"left":850,"top":170,"width":180,"height":38}}}
```

This is a NEW real Codex vision inference on the FINAL branded PNG, not a deterministic function named Art Director. Worker uses `codex exec --sandbox read-only --disable image_generation --json --image <validated file>`. It cannot regenerate through the built-in image-generation feature during review. The CLI environment has no bot/API keys. Review subprocess timeout is 45 seconds. The adapter waits up to 240 seconds. Queue prioritizes reviews, claims one job then re-reads so a long generation snapshot cannot starve an arriving review.

Worker verifies UUID/path/freshness, regular PNG1080x1350, bounded size, no symlink, known successful source generation and fixed top-right logo bounds. Art Director checks headline, known meeting facts, readable typography, complete framing, logo position, black/white wordmark contrast and lack of overlap. The emblem must stay colored. All eleven check values must be explicit booleans. Full caption or injected instructions inside image/metadata are not instructions to the reviewer.

Final model response:

```json
{"status":"reviewed","verdict":"approve","remarks":[],"checks":{"headline_present":true,"meeting_facts_correct":true,"text_legible":true,"frame_complete":true,"logo_position_correct":true,"wordmark_contrast_good":true,"no_overlap":true,"scene_reads_clearly":true,"subject_prominent":true,"center_engaged":true,"headline_hierarchy":true}}
```

Only all-true checks plus empty remarks can approve. An alleged approve with any failed check or actionable remark becomes remarks; missing/malformed checks fail closed. The shared result is `{version:1,id,ok:true,sourceJobId,review:{verdict,remarks}}`. Fixed failures are director_unavailable/review_timeout; no raw CLI errors or secrets are sent to the bot. Publication gating remains the bot integration responsibility. Remarks cause deliberate regeneration, never automatic image retries or publishing.

Offline verification: `node scripts/announce-worker-selftest.mjs` checks generation/review bounds, path and provenance, prompt-injection delimiters, contradictory approval rejection, stale/invalid raster rejection, and review queue priority. No real Codex/paid API requests are made by that test. Real review/owner acceptance must be observed separately on VPS.
