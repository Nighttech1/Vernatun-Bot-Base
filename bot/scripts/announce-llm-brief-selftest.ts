import { env } from "../src/env.js";
import { buildAiKeys } from "../src/llm/keys.js";
import {
  extractCaptionInstructionsFromBrief,
  generateAnnounceFromBrief,
} from "../src/modules/preflightPoster/generateAnnounce.js";
import { DEFAULT_ANNOUNCE_FOOTER } from "../src/modules/preflightPoster/types.js";

const USER_EXACT =
  "суббота 13 июня 16:00, SunVolley ул. Радио 23/9, играем в волейбол, фон 9 в описании укажи что после волейбола мы пойдем в греческий ресторан!";

const USER_WITH_POSTER_QUOTE =
  'суббота 13 июня 16:00, SunVolley ул. Радио 23/9, "ՎՈԼԵՅԲՈԼԻ ԽԱՂ" играем, фон 9 в описании укажи что после волейбола мы пойдем в греческий ресторан!';

const USER_WITH_MANDATORY_APPEND =
  'суббота 13 июня 16:00, SunVolley ул. Радио 23/9, играем в волейбол, фон 9 *Запись и детали: https://t.me/vernatun/99*';

const MANDATORY_LINK = "https://t.me/vernatun/99";

const AI_CLICHE_PATTERNS = [
  /не упустите возможность/i,
  /не упустите шанс/i,
  /это ваша возможность/i,
  /уникальная возможность/i,
  /станьте частью/i,
  /стать частью/i,
  /присоединяйтесь к нашей семь/i,
  /найдите новых друзей/i,
  /найти друзей/i,
  /заведите новые знакомства/i,
  /уникальный шанс/i,
  /раскройте свой потенциал/i,
  /погрузитесь в незабываемую атмосферу/i,
  /погрузитесь в атмосферу/i,
  /исследовать горизонты/i,
  /открыть для себя/i,
  /хватит\s+делать\s+вид/i,
  /(^|\n)\s*хватит\b/imu,
  /разбер[её]мся/i,
  /приход[ия]те?,?\s*чтобы/i,
];

function countSentences(text: string): number {
  const parts = text
    .split(/[.!?…]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
  return parts.length;
}

/** Основное тело post_text: всё между заголовком и блоком 📍/📅 (без ИИ-разделителей). */
function extractMainBodyFromPostText(postText: string): string {
  let t = postText
    .replace(/\n?📍\s*Место:[\s\S]*$/iu, "")
    .replace(/\n?📅\s*Дата и время:[\s\S]*$/iu, "")
    .trim();
  // На случай старых текстов с --- — убрать, но не полагаться на них как на структуру
  t = t
    .split(/\n/)
    .filter((line) => !/^[\s]*[-—–−‒―]+[\s]*$/u.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const paragraphs = t
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length >= 2) {
    // Первая строка/абзац — хук-заголовок; остальное — тело
    return paragraphs.slice(1).join("\n\n");
  }
  return t;
}

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

function assertNoAiCliche(text: string, label: string): void {
  for (const p of AI_CLICHE_PATTERNS) {
    assert(!p.test(text), `${label} must not match AI cliché ${p}: ${text.slice(0, 120)}`);
  }
}

function countEmoji(text: string): number {
  const m = text.match(/\p{Extended_Pictographic}/gu);
  return m?.length ?? 0;
}

function assertRichAnnouncePostText(postText: string, label: string): void {
  assert(postText.length >= 100, `${label} too short (${postText.length} chars)`);
  assert(postText.length <= 1600, `${label} too long (${postText.length} chars) — target ~3 sentences`);
  const mainBody = extractMainBodyFromPostText(postText);
  const sentences = countSentences(mainBody);
  assert(
    mainBody.length >= 40,
    `${label} main body too thin (${mainBody.length}): ${mainBody.slice(0, 200)}`,
  );
  assert(
    sentences >= 2 && sentences <= 5,
    `${label} main body must have ~3 sentences (accept 2–5), got ${sentences}: ${mainBody.slice(0, 200)}\nFULL:\n${postText}`,
  );
  assert(/📍\s*Место:/i.test(postText), `${label} must include place block`);
  assert(/📅\s*Дата и время:/i.test(postText), `${label} must include datetime block`);
}

const aiKeys = buildAiKeys(env);
const hint = extractCaptionInstructionsFromBrief(USER_EXACT);
assert(hint != null && /ресторан/i.test(hint), "caption hint parsed");

const gen = await generateAnnounceFromBrief(aiKeys, USER_EXACT);
if (!gen.ok) {
  console.error("FAIL announce-llm-brief:selftest LLM:", gen.error);
  process.exit(1);
}

const { title, subtitle, post_text, footer } = gen.data;
const posterCombined = `${title} ${subtitle}`.toLowerCase();
assert(!/ресторан|ужин/.test(posterCombined), `poster must not mention restaurant: ${title} | ${subtitle}`);
assert(/ресторан|греческ/i.test(post_text), `post_text must mention restaurant: ${post_text.slice(0, 120)}`);
assert(footer === DEFAULT_ANNOUNCE_FOOTER, `footer must be default: ${footer}`);
assert(!/[?？]\s*$/.test(post_text.trim()), `post_text must not end with question: ${post_text.slice(-80)}`);
assertNoAiCliche(post_text, "post_text");
assertRichAnnouncePostText(post_text, "post_text");
assert(countEmoji(post_text) >= 1, `post_text should have at least one emoji for hook`);

const genQuote = await generateAnnounceFromBrief(aiKeys, USER_WITH_POSTER_QUOTE);
if (!genQuote.ok) {
  console.error("FAIL announce-llm-brief:selftest poster quote LLM:", genQuote.error);
  process.exit(1);
}
assert(
  genQuote.data.title === "ՎՈԼԵՅԲՈԼԻ ԽԱՂ",
  `poster title must be exact quote, got: ${genQuote.data.title}`,
);
assertNoAiCliche(genQuote.data.post_text, "post_text with quote brief");
assertRichAnnouncePostText(genQuote.data.post_text, "post_text with quote brief");

const genMandatory = await generateAnnounceFromBrief(aiKeys, USER_WITH_MANDATORY_APPEND);
if (!genMandatory.ok) {
  console.error("FAIL announce-llm-brief:selftest mandatory append LLM:", genMandatory.error);
  process.exit(1);
}
const mandatoryTail = genMandatory.data.post_text.split("\n\n").slice(-1)[0] ?? "";
assert(
  mandatoryTail.includes(MANDATORY_LINK),
  `post_text must end with mandatory link block, tail: ${mandatoryTail.slice(0, 120)}`,
);
assert(
  genMandatory.data.post_text.endsWith(`Запись и детали: ${MANDATORY_LINK}`),
  `mandatory append must be verbatim at end, got tail: ${genMandatory.data.post_text.slice(-120)}`,
);
assertNoAiCliche(genMandatory.data.post_text, "post_text with mandatory append");

console.log("OK announce-llm-brief:selftest", {
  title: title.slice(0, 60),
  posterQuoteTitle: genQuote.data.title,
  mandatoryTail: mandatoryTail.slice(0, 80),
  postPreview: post_text.slice(0, 80),
});
