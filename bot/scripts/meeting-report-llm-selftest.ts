import { env } from "../src/env.js";
import { buildAiKeys } from "../src/llm/keys.js";
import {
  generateMeetingReportText,
  isValidMeetingReportShape,
  normalizeMeetingReportText,
  REPORT_AI_CLICHE_PATTERNS,
  countReportSentences,
} from "../src/modules/meetingReport/generateReportText.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const SAMPLE_ANNOUNCE = `
🔔 АНОНС ВСТРЕЧИ: ЧТО МЫ СКАЗАЛИ НЕ ТАК?
Разбираем забавные ошибки в армянском и почему одно слово может всё испортить.

📍 Где: Циферблат, Кузнецкий мост
⏰ Когда: суббота 20:00
`.trim();

const keys = buildAiKeys(env);
assert(Boolean(keys.openaiApiKey || keys.polzaApiKey), "AI key required for meeting-report-llm-selftest");

const r = await generateMeetingReportText(keys, SAMPLE_ANNOUNCE);
assert(r.ok, r.ok ? "" : `LLM error: ${r.error}`);
if (!r.ok) process.exit(1);

const text = normalizeMeetingReportText(r.text);
assert(isValidMeetingReportShape(text), `bad shape:\n${text}`);
const [body, closing] = text.split(/\n\s*\n/);
assert(countReportSentences(body ?? "") === 3, `body need 3, got ${countReportSentences(body ?? "")}`);
assert(Boolean(closing && closing.length >= 8), "closing present");
assert(/спасибо|благодар|следите|обнял|дальше/i.test(closing ?? ""), `closing vibe: ${closing}`);
assert(text.length > 60, "text too short");
for (const p of REPORT_AI_CLICHE_PATTERNS) {
  assert(!p.test(text), `AI cliché matched ${p}: ${text}`);
}
assert(Boolean(r.topic && r.topic.length >= 3), `topic extracted: ${r.topic}`);

const MANUAL_TOPIC = "ПОДУШЕЧНЫЕ БОИ И АРМЯНСКИЕ СЛОВА";
const r2 = await generateMeetingReportText(keys, SAMPLE_ANNOUNCE, { topicOverride: MANUAL_TOPIC });
assert(r2.ok, r2.ok ? "" : `LLM override error: ${r2.error}`);
if (!r2.ok) process.exit(1);
assert(r2.topic === MANUAL_TOPIC, `override topic stored: ${r2.topic}`);
assert(isValidMeetingReportShape(r2.text), `override shape:\n${r2.text}`);
const lower = r2.text.toLowerCase();
assert(
  /подуш|бо[йи]|армян/i.test(lower),
  `override text should reflect manual topic, got:\n${r2.text}`,
);

console.log("OK meeting-report-llm-selftest");
console.log("provider:", r.provider);
console.log("topic:", r.topic);
console.log("sample:\n" + text);
console.log("override topic:", r2.topic);
console.log("override sample:\n" + r2.text);
