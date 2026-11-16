import {
  appendMandatoryPostText,
  ensurePostTextMetaBlock,
  extractBackgroundNumberFromBrief,
  extractCaptionInstructionsFromBrief,
  extractFooterFromBrief,
  extractMandatoryAppendFromBrief,
  extractPosterQuotesFromBrief,
  looksLikeAnnounceBrief,
  parseAnnounceJson,
  stripBriefMetaForLlm,
  stripStandaloneSeparatorLines,
  stripTrailingQuestionFromPostText,
} from "../src/modules/preflightPoster/generateAnnounce.js";

const USER_EXACT =
  "суббота 13 июня 16:00, SunVolley ул. Радио 23/9, играем в волейбол, фон 9 в описании укажи что после волейбола мы пойдем в греческий ресторан!";
import { mod1BackgroundFilenameForNumber } from "../src/modules/vocabRenderer/backgroundsCsv.js";
import { DEFAULT_ANNOUNCE_FOOTER } from "../src/modules/preflightPoster/types.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const custom = parseAnnounceJson(
  JSON.stringify({
    post_text: "Текст поста",
    title: "ЗАГОЛОВОК",
    subtitle: "подзаголовок",
    date: "19 мая",
    time: "20:00",
    location: "Ереван",
    footer: "@mosarmclub",
  }),
);
assert(custom?.footer === "@mosarmclub", "custom footer");

const fallback = parseAnnounceJson(
  JSON.stringify({
    post_text: "Текст",
    title: "ТЕМА",
    subtitle: "",
    date: "1",
    time: "19:00",
    location: "Место",
  }),
);
assert(fallback?.footer === DEFAULT_ANNOUNCE_FOOTER, "default footer");

const noQuestion = parseAnnounceJson(
  JSON.stringify({
    post_text: "Приглашаем на встречу.\n\nБудет интересно!\n\nПридёте?",
    title: "ТЕМА",
    subtitle: "",
    date: "1",
    time: "19:00",
    location: "Место",
  }),
);
assert(noQuestion?.post_text != null && !/[?？]\s*$/.test(noQuestion.post_text), "strip trailing question");

assert(
  stripTrailingQuestionFromPostText("Абзац один.\n\nКто придёт?") === "Абзац один.",
  "stripTrailingQuestionFromPostText paragraph",
);

const fromBrief = extractFooterFromBrief(
  "Встреча в субботу 15:00, кафе.\nВнизу постера: @mosarmclub",
);
assert(fromBrief === "@mosarmclub", `extractFooterFromBrief got ${fromBrief}`);

const fromBriefDash = extractFooterFromBrief("Тема клуба. Подпись внизу — @channel_test");
assert(fromBriefDash === "@channel_test", `extractFooterFromBrief dash got ${fromBriefDash}`);

const fromInline = extractFooterFromBrief(
  "/draft_post воскресенье 15:00 кафе. Внизу постера: @mosarmclub",
);
assert(fromInline === "@mosarmclub", `extractFooterFromBrief inline got ${fromInline}`);

const capsDate = parseAnnounceJson(
  JSON.stringify({
    post_text: "Текст",
    title: "ТЕМА",
    subtitle: "",
    date: "19 МАЯ 2026",
    time: "20:00",
    location: "Место",
  }),
);
assert(capsDate?.date === "19 мая 2026", `date lowercase got ${capsDate?.date}`);

assert(extractBackgroundNumberFromBrief("встреча в субботу, фон: 3") === 3, "bg colon");
assert(extractBackgroundNumberFromBrief("тема клуба, фон 7") === 7, "bg space");
assert(extractBackgroundNumberFromBrief("background: 12") === 12, "bg english");
assert(extractBackgroundNumberFromBrief("без фона") === null, "bg absent");

const userBrief =
  "суббота 13 июня 16:00, SunVolley ул. Радио 23/9с2 Играем в волейбол! фон 9";
assert(extractBackgroundNumberFromBrief(userBrief) === 9, "bg at end of brief");
assert(looksLikeAnnounceBrief(userBrief), "looksLikeAnnounceBrief user sample");
assert(looksLikeAnnounceBrief(USER_EXACT), "looksLikeAnnounceBrief user exact from screenshot");
assert(extractBackgroundNumberFromBrief(USER_EXACT) === 9, "bg from user exact");
assert(
  extractCaptionInstructionsFromBrief(USER_EXACT)?.includes("ресторан"),
  "caption hint from user exact",
);
const stripped = stripBriefMetaForLlm(USER_EXACT);
assert(!/фон\s*9/i.test(stripped), "strip removes фон");
assert(!/в\s+описании/i.test(stripped), "strip removes в описании");
assert(!looksLikeAnnounceBrief("привет как дела"), "looksLikeAnnounceBrief reject short");
assert(extractBackgroundNumberFromBrief("ул. Радио 23/9, фон 10") === 10, "bg not from address");
assert(extractBackgroundNumberFromBrief("ул. Радио 23/9 без фона") === null, "no bg from 23/9");

assert(
  mod1BackgroundFilenameForNumber(9).includes("9.jpg"),
  "mod1BackgroundFilenameForNumber",
);

const posterOne = extractPosterQuotesFromBrief(
  'суббота 16:00, кафе, "ՎՈԼԵՅԲՈԼԻ ԽԱՂ" фон 5',
);
assert(posterOne.title === "ՎՈԼԵՅԲՈԼԻ ԽԱՂ", `poster quote title got ${posterOne.title}`);
assert(posterOne.subtitle === null, "single quote no subtitle");

const posterTwo = extractPosterQuotesFromBrief(
  'воскресенье 18:00 "ԽԱՂ" "ՄԵԶ ՄԻԱՍԻՆ"',
);
assert(posterTwo.title === "ԽԱՂ" && posterTwo.subtitle === "ՄԵԶ ՄԻԱՍԻՆ", "two poster quotes");

const strippedQuotes = stripBriefMetaForLlm('16:00 кафе "ՎՈԼԵՅԲՈԼ" фон 3');
assert(!/ՎՈԼԵՅԲՈԼ/.test(strippedQuotes), "strip removes quoted poster text");

const mandatoryOne = extractMandatoryAppendFromBrief(
  "суббота 16:00, кафе, *Запись: https://t.me/vernatun/42* фон 5",
);
assert(
  mandatoryOne === "Запись: https://t.me/vernatun/42",
  `mandatory append got ${mandatoryOne}`,
);

const mandatoryTwo = extractMandatoryAppendFromBrief(
  "воскресенье 18:00 *Строка 1* *Строка 2 с https://example.com*",
);
assert(
  mandatoryTwo === "Строка 1\n\nСтрока 2 с https://example.com",
  `two mandatory blocks got ${mandatoryTwo}`,
);

const appended = appendMandatoryPostText("Текст от нейросети.", "Ссылка: https://t.me/x");
assert(
  appended === "Текст от нейросети.\n\nСсылка: https://t.me/x",
  `appendMandatoryPostText got ${appended}`,
);

const strippedMandatory = stripBriefMetaForLlm(
  "16:00 кафе *Запись: https://t.me/x* фон 3",
);
assert(!/https:\/\/t\.me\/x/.test(strippedMandatory), "strip removes mandatory asterisk text");

const topicParsed = parseAnnounceJson(
  JSON.stringify({
    post_text: "Текст",
    topic: "ТЕМА",
    description: "подзаголовок",
    datetime: "19 мая 2026 20:00",
    location: "Место",
  }),
);
assert(topicParsed?.title === "ТЕМА", "topic alias -> title");
assert(topicParsed?.time === "20:00", `datetime alias time got ${topicParsed?.time}`);
assert(topicParsed?.date.includes("19 мая"), `datetime alias date got ${topicParsed?.date}`);

const withMeta = ensurePostTextMetaBlock("Короткий текст без блока.", {
  location: "SunVolley",
  date: "13 июня",
  time: "16:00",
});
assert(/📍\s*Место:\s*SunVolley/i.test(withMeta), "ensure place block");
assert(/📅\s*Дата и время:\s*13 июня,\s*16:00/i.test(withMeta), "ensure when block");
assert(!/^---$/m.test(withMeta) && !/^—$/m.test(withMeta), "ensure meta uses blank lines, not ---");
const already = ensurePostTextMetaBlock("Текст\n📍 Место: X\n📅 Дата и время: Y", {
  location: "Z",
  date: "d",
  time: "t",
});
assert(already.includes("Место: X") && !already.includes("Место: Z"), "do not duplicate meta");

const strippedSeps = stripStandaloneSeparatorLines(
  "Хук 🔥\n---\nТело — точно будет жарко.\n—\n📍 Место: X\n📅 Дата и время: Y\n---",
);
assert(!/^---$/m.test(strippedSeps), "strip removes --- lines");
assert(!/^—$/m.test(strippedSeps), "strip removes em-dash lines");
assert(strippedSeps.includes("Тело — точно будет жарко."), "strip keeps mid-sentence em-dash");
assert(/📍\s*Место:\s*X/i.test(strippedSeps), "strip keeps place block");

const parsedWithSeps = parseAnnounceJson(
  JSON.stringify({
    post_text: "Хук\n---\nТри предложения — и всё.\n—\n📍 Место: Кафе\n📅 Дата и время: завтра, 18:00",
    title: "ТЕМА",
    subtitle: "",
    date: "завтра",
    time: "18:00",
    location: "Кафе",
  }),
);
assert(parsedWithSeps != null, "parse with separators");
assert(!/^[-—–−‒―]+$/m.test(parsedWithSeps!.post_text), "parseAnnounceJson strips separator lines");
assert(parsedWithSeps!.post_text.includes("Три предложения — и всё."), "parse keeps mid-sentence dash");

console.log("OK announce-json-parse-selftest");
