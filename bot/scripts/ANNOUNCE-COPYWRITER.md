# Announcement copywriter and visual story stage

The worker runs three separate ChatGPT-managed Codex inferences: copywriter → native image generation → Art Director review of the final branded PNG. No external scripts from the sources below were downloaded or executed. No separately billed image HTTP API or API-key fallback is used. The copywriter is a real model inference, not the layout-selection algorithm.

## Editorial rules

The copywriter writes for existing channel members. It opens with an observation or question specific to this meeting topic, invites a discussion naturally, and preserves known practical details. It does not introduce the club or use legacy ArtSpeakingClub/ArmSpeakClub/ESL terminology. Concrete details and a recognisable human voice take priority over sales formulas, theatrical contrasts, stock phrases and forced lists. Missing facts remain unknown; no invented dates, addresses, fees, links or registration requirements.

The copywriter separately plans `visual.scene`, `visual.topicConnection` and `visual.camera`. Those describe concrete topic-specific action/objects, explain the connection to the topic, and set framing/light/perspective. Recent scenes are context for the model; an exact repeated scene is rejected. Semantic freshness still depends on the model and should be assessed from actual outputs, not inferred from a different hash.

Six camera briefs vary framing, angle and subject placement. Selection excludes the last three successful layout IDs. Keep existing IDs for history compatibility. The central-pause ID now means a close central subject. Frame a recognizable subject at roughly half to two thirds of the width with a meaningful action through the middle. Leave texture under the future lettering. The renderer adds local contrast, a large heading, practical details and the original logo. Keep the decisive gesture and faces clear of those layers. See the [review checklist and references](ANNOUNCE-ART-DIRECTOR.md).

## Protocol and failure behavior

Incoming generation queue and outgoing `fields` protocol remain version 1. The additional internal copywriter response is:

```json
{"status":"written","fields":{"post_text":"...","title":"...","subtitle":"","date":"","time":"","location":"","footer":""},"visual":{"scene":"...","topicConnection":"...","camera":"..."},"checks":{"facts_supported":true,"existing_members_voice":true,"topic_specific_scene":true,"edited_for_natural_language":true}}
```

All seven existing fields must be strings. The title is required and bounded to 160 characters, subtitle to 240, caption to 3000; the footer must be empty. Each visual field must be nonempty and at most 2000 characters. All four checks must be true. A standard single `Дата:`, `Время:`, `Место:` line locks the corresponding exact field value, including an explicitly empty value. Conflicting duplicate fact labels fail closed. A `Тема:` line takes priority: its entire value is the exact title and subtitle is empty, matching the owner's latest requirement for sheet topics. Only when there is no `Тема:` line, quoted poster title/subtitle mirror the established extraction: straight quote pairs take precedence, otherwise guillemet pairs; the first is the title, the second the subtitle (or empty when absent). The model cannot creatively rename supplied poster text. Freeform briefs retain the model's supported-facts checks. The known facts are also included in the copywriter prompt.

The copywriter executes with `--sandbox read-only --disable image_generation`, a clean environment without bot/DB/API secrets, and a maximum 240 seconds within the existing overall generation deadline. Its separate logs and locked response are private files `copywriter.jsonl`, `copywriter.stderr.log`, `locked-copywriter.json` under the job workspace. If the CLI timer expires while exiting, the worker accepts only a single completed turn with an intact final message. It then runs the normal validation for that stage. Partial, cancelled, failed, malformed or oversized responses remain blocked. The same rule applies to image and director output. The director has 360 seconds with 480 seconds on the calling side. When review is unavailable, only the owner of the current private preview can request another review of the same PNG. A review with remarks is final for that image. Invalid or incomplete copywriting stops before image generation with `copywriter_unavailable` or `copywriter_timeout`; there are no automatic retries.

Image generation receives the locked copywriter fields, visual concept and chosen composition. Its field rewrites are ignored: shared result fields come only from the locked copywriter. The Art Director subsequently compares the actual final PNG to those locked short fields. The full separate caption is not required on the poster.

The successful generation result adds optional evidence metadata:

```json
{"creative":{"copywriterThreadId":"UUID","layoutId":"left-editorial","visual":{"scene":"...","topicConnection":"...","camera":"..."}}}
```

Existing consumers can ignore it. Private `art-direction-history.json` stores the latest 20 successfully generated directions (`id`, `layoutId`, `scene`), even when a later review finds a defect, so the next request does not repeat that direction. Review and human publication gates are unchanged. No automatic remake or channel publication is introduced.

## Private questions after publication

The bot can queue a separate `meeting-discussion` request only after successful announcement publication. It is an independent text-only facilitator inference, with no image-generation feature and no future-topic selection. The worker does not send messages; the bot adapter delivers the validated result privately to the owner, never to the channel.

```json
{"version":1,"id":"UUID","kind":"meeting-discussion","createdAt":1794128400000,"topic":"Exact published topic","caption":"Published announcement caption"}
```

Input topic is a nonempty string up to 500 characters; caption is up to 8000. The dedicated Codex invocation uses `--sandbox read-only --disable image_generation`, the same clean environment and a 120-second maximum. It returns internal JSON with `status:discussed`, the exact topic, exactly 20 question strings, and five mandatory true checks: `open_ended`, `medium_difficulty`, `varied_positions`, `topic_specific`, `no_politics_religion_history`. Questions are 20-500 characters each, genuinely open-ended, accessible without specialist knowledge, varied in opinion/experience/trade-off, and outside politics, religion and history. The prompt asks for a three-hour discussion progression without numbered strings. Structural validation rejects missing checks, changed topic, wrong count, duplicate normalized questions and closed-question openings. Semantic appropriateness relies on the actual inference, not a claim that string validation proves it.

Successful shared result:

```json
{"version":1,"id":"UUID","ok":true,"discussion":{"topic":"Exact published topic","questions":["... exactly 20 ..."]}}
```

Errors use fixed `discussion_unavailable` or `discussion_timeout`, without automatic retry or image fallback. Queue priority is final Art Director reviews, then post-publication discussion guides, then new images, then malformed requests. Questions do not mutate the topic sheet. Private delivery and deduplication are the bot adapter's responsibility.

## Topic proposals for explicitly requested free dates

The separate `meeting-topics` inference proposes topics only; it cannot read or write Google Sheets. The TS adapter first reads the current schedule, omits filled dates, and creates no AI request when there are no free dates.

```json
{"version":1,"id":"UUID","kind":"meeting-topics","createdAt":1794128400000,"dates":["2026-11-14","2026-11-15"],"recentTopics":["Already filled topic"]}
```

Dates must be 1-60 unique valid ISO calendar dates. Recent topics are at most 100 strings of at most 500 characters. The real text-only Codex invocation runs read-only with image generation disabled and a 120-second maximum. Its prompt requires accessible medium-difficulty subjects deep enough for a three-hour discussion, different defensible positions, varied central issues, no politics/religion/history and no compulsory Armenian context. Each title is exactly 3-4 Russian words, with no subtitle, punctuation, dates or promotional filler. Already filled topics are context, never replacements.

The internal response uses `status:planned`, a `topics` array and five mandatory true checks: `open_discussion`, `medium_difficulty`, `three_hour_depth`, `no_politics_religion_history`, `distinct_topics`. The parser verifies the exact requested date count and order, unchanged dates, Russian 3-4-word titles and no normalized duplicates either in the new proposals or among recent topics. Hyphenated Russian words count as one word. The model is also explicitly instructed to avoid semantic repetitions; string uniqueness alone does not prove semantic freshness.

```json
{"version":1,"id":"UUID","ok":true,"topics":[{"date":"2026-11-14","topic":"Дружба после больших перемен"},{"date":"2026-11-15","topic":"Честность в сложных разговорах"}]}
```

Fixed failures are `topics_unavailable` and `topics_timeout`; no automatic retry, image/API fallback, publication or table write is performed by the worker. The TS adapter validates results against the freshly read free slots and owns authorized writes. Overall queue priority is Art Director reviews → private discussion guides → topic proposals → new image generations → malformed jobs.

## Sources and attribution

Researched 2026-11-08 using primary GitHub files. This is an original short application-specific prompt informed by these open skills, not a wholesale installation of their agent instructions:

- Corey Haines, [copywriting skill](https://github.com/coreyhaines31/marketingskills/blob/main/skills/copywriting/SKILL.md), [MIT license](https://github.com/coreyhaines31/marketingskills/blob/main/LICENSE), copyright 2025 Corey Haines. Adapted principles: define what the audience already knows, prefer concrete supported claims and ordinary language, develop alternatives internally, then lock the selected copy before downstream work. Landing-page selling structures were intentionally not applied to an existing-members invitation.
- Siqi Chen, [humanizer skill](https://github.com/blader/humanizer/blob/main/SKILL.md), [MIT license](https://github.com/blader/humanizer/blob/main/LICENSE), copyright 2025 Siqi Chen. Adapted principles: preserve meaning and facts, remove generic staged language, avoid mechanical rhetorical patterns, read/edit the draft for a particular reader. Its broad hard punctuation bans were not imported; normal Russian wording remains allowed.

MIT permission notice, retained for the adapted source principles:

Copyright (c) 2025 Corey Haines

Copyright (c) 2025 Siqi Chen

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
