# Schedule editing — Trainer and Architect, 2026-11-19

## Readiness
Trainer B for implementation; C for live spreadsheet write until actual EVENTS schema/ID and Apps Script deployment capability proven. Read fresh bot-code README/topics-writer.gs, cartelQuickMenu, index and env. Existing writer is documented installed v3 (2026-11-08) but only targets Темы встреч with read_context/fill_empty_rows/replace_topic. Existing HMAC URL/secret can be reused only after deployment adds authenticated EVENTS actions. A repository .gs change does not update the running WebApp. Root is inspecting actual sheet+website; do not invent its schema. Preserve native generated vocabulary background unchanged.

## Scope and acceptance
- New private Cartel «Расписание» /schedule flow accepts a text instruction or Telegram voice only while that administrator is awaiting schedule input. Other bot text/voice flows remain untouched.
- Read current EVENTS rows before AI planning; the model returns only a constrained JSON proposal, never tools, URLs, formulas, AppsScript code or unrestricted ranges.
- Show recognized voice transcript, explicit Moscow date/time interpretation and exact before→after row/field diff. No write before explicit approval of that preview. Ambiguous date/event/field asks clarification; no guess and no paid repeat loop.
- Bound to spreadsheet1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls and exact EVENTS sheetId/name verified by root. Do not touch first tab Темы встреч or other sheets. EVENTS stable event ID, not row index, identifies edits; rowNumber may be diagnostic only.
- Define runtime schema allowlist from actual website contract. Preserve unknown columns, formulas, unchanged values and extra tabs. Change only requested fields, bounded maximum changes (suggest≤10 events/proposal). Deletion requires visible explicit delete action; default prefer cancelled status if website supports it.
- Every proposal stores owner ID, opaque draft ID, expiry, canonical base snapshot/version hash, planned operations and operation ID. Reauthorize private Cartel on input AND callback. Wrong owner/stale/cancelled/already consumed IDs cannot write. One active parse/apply per administrator; shared sheet lock+CAS handles multiple admins.
- Approval rereads affected IDs and compares expected previous fields/version before applying. Any conflict writes NOTHING, shows fresh state, requires new approval. Never silently rebase or rerun model after approval.
- Writer authenticates existing HMAC envelope (5min timestamp), uses ScriptLock, persistent/bounded idempotency record operationID→payloadHash/result (cache alone insufficient after restart/10min), validates WHOLE batch before first mutation, applies all allowed changes then flush+readback. Retried timeout uses same operationID and payload, never a new insert. Do not infer atomic all-or-nothing guarantee from sequential setValue without explicit recovery.
- Formula injection: reject leading whitespace/control plus =,+,-,@ for untrusted free text or write explicit plain-text cells safely; do not reject legitimate typed ISO dates/numeric values through blanket string rule. No unrestricted hyperlink/formula fields. Read existing formulas separately and protect any formula cell.
- Use Europe/Moscow throughout; relative dates resolved against received message date, explicit timezone shown in preview. Validate real calendar dates,24h times, end≥start, identifier uniqueness, max field lengths, URLs only if allowlisted schema requires them.
- Post-success signed readback must match approved affected event objects. Website refresh/auto-read proof separately confirms exact same source; mocked write is not live success.

## Voice provider
Prefer existing Polza credential with official supported transcription API; no secret in source/logs/URLs. Official Polza page https://polza.ai/collections/stt confirms multipart POST https://polza.ai/api/v1/audio/transcriptions and model openai/whisper-large-v3-turbo, common bearer key, text response via SDK .text. Official https://polza.ai/use-cases/protokoly-vstrech also documents ai-sage/gigaam-v3, language ru. Do not assume the model supports Telegram OGG without reference/test; either verify format or use confirmed OpenAI /v1/audio/transcriptions (official https://developers.openai.com/api/docs/guides/speech-to-text explicitly lists OGG and25MB). Model IDs current per official source, configurable; do not invent /chat/completions ASR. Limit voice duration (suggest120s) and bytes (suggest10MB), MIME sniffing, download only Telegram getFile result via existing proxy, abort/timeouts, delete temp file finally. Never log token-containing Telegram file URL. Display transcript before edit approval; ASR errors/hallucinations must not write. Missing ASR credentials/provider gives truthful text fallback, not fake voice capability.

## File ownership / chain
1. Trainer→Architect: this note and verified source facts before code.
2. AI Bridge owns schedule instruction parser, ASR adapter and typed schemas, bounded JSON and ambiguity handling, provider docs references.
3. Backend owns EVENTS writer/client HMAC/CAS/idempotency/readback and AppsScript action routing preserving doGet/topics routes. New module bot/src/modules/schedule/{types,client,planner,...} recommended rather than overloading topicPlanner semantics.
4. Coder/Backend owns registerSchedule.ts private state/preview approval; index wiring and shared capture blockers; familyMenu/cartelQuickMenu/help routing edits serialized under one author.
5. Independent Tester tests auth, schema, conflicts, retries, formula injection, voice, existing topic routes and website integration. No source-author self-acceptance.
6. Deployer stages bot code and separately deploys actual AppsScript using existing authorized route; if unsupported, report exact one owner step and do not claim live editing. Root Client independently reviews commit, actual Actions/AppsScript/readback and website visible result.

## Tests / gates
- Text valid add/update/cancel and ambiguous references; strict unknown action/field/ID rejection, malicious sheet content as data, large operations blocked.
- Unauthorized/group input never triggers ASR/AI/read/write; another user cannot approve; expired/stale/cancelled/repeat/concurrent callbacks yield at most one apply.
- Writer bad HMAC/replay mismatch/schema drift/formula cells/leading control formula strings reject; full prevalidation prevents partial mutation; same idempotent op returns same result; different payload same op conflicts; timeout readback avoids duplicate insertion.
- ASR mocked HTTP contracts MIME/size/timeouts/empty transcript and path cleanup; one actual owner voice private preview smoke when authorized and live provider ready (no sheet mutation). No logging credentials/audio.
- Live signed read proves EVENTS and first tab preserved. One explicit approved bounded live edit/readback→website read proof; restore only with separately reviewed diff if test change is needed.
- Existing topics planner and vocab worker/render suites/build pass; native image generation untouched. Safe staged VPS backup/rollback, database/auth/queue preservation.

## Actual roles in this preparation
This child sequentially performed Trainer and Architect review. Parent is Orchestrator; root is Client. No independent Tester or deploy performed by this child; do not label this note a live acceptance.
