import {
  buildMeetingReportUserPrompt,
  countReportSentences,
  extractAnnounceTopic,
  isValidMeetingReportShape,
  normalizeMeetingReportText,
  REPORT_AI_CLICHE_PATTERNS,
} from "../src/modules/meetingReport/generateReportText.js";
import { DEFAULT_REPORT_CLOSING } from "../src/modules/meetingReport/types.js";
import {
  resolveChannelOnlyDestination,
  formatPublishDestinationsHint,
} from "../src/modules/shared/publishTargets.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const ideal =
  "Вчера мы полтора часа выясняли, почему одно неверно сказанное армянское слово может случайно лишить тебя наследства. Подушки летали по залу быстрее, чем наши попытки вспомнить правильные ударения, но в итоге выжили все. Кажется, после такого опыта нас не испугает даже самый суровый разговор с армянской бабушкой.\n\n" +
  "Спасибо всем, кто пришел! Дальше — только больше, следите за анонсами 🔥";
assert(isValidMeetingReportShape(ideal), "ideal shape");
assert(countReportSentences(ideal.split(/\n\s*\n/)[0]!) === 3, "ideal body 3");

const flat =
  "Первое предложение про тему. Второе про атмосферу. Третье про практику. Спасибо всем, кто пришел! Дальше — больше.";
const nFlat = normalizeMeetingReportText(flat);
assert(isValidMeetingReportShape(nFlat), `flat → shape: ${JSON.stringify(nFlat)}`);
assert(nFlat.includes("\n\n"), "flat has blank line");

const tooFew = "Только одно предложение про встречу.";
const nFew = normalizeMeetingReportText(tooFew);
assert(isValidMeetingReportShape(nFew), `tooFew → shape: ${nFew}`);
assert(nFew.includes(DEFAULT_REPORT_CLOSING.slice(0, 20)), "closing fallback");

const empty = normalizeMeetingReportText("   ");
assert(isValidMeetingReportShape(empty), "empty → shape");

const topic = extractAnnounceTopic(
  "🔔 АНОНС ВСТРЕЧИ: ЧТО МЫ СКАЗАЛИ НЕ ТАК?\nДелимся ошибками.\n📍 Где: кафе",
);
assert(topic.toUpperCase().includes("ЧТО МЫ СКАЗАЛИ"), `topic extract: ${topic}`);
assert(!topic.toUpperCase().includes("АНОНС"), `topic clean: ${topic}`);

assert(REPORT_AI_CLICHE_PATTERNS.some((p) => p.test("погрузились в атмосферу")), "cliche detect");

const promptManual = buildMeetingReportUserPrompt("ПОДУШЕЧНЫЕ БОИ", "старый анонс про другую тему");
assert(promptManual.includes("ПОДУШЕЧНЫЕ БОИ"), "prompt uses manual topic");
assert(promptManual.includes('строго по теме "ПОДУШЕЧНЫЕ БОИ"'), "prompt steers to manual topic");

const env = {
  telegramChannelId: "@mosarmclub",
  testChatId: "-1001",
  mainChatId: "-1002",
  broadcastChatMode: "auto" as const,
  nodeEnv: "development",
} as Parameters<typeof resolveChannelOnlyDestination>[0];

const onlyCh = resolveChannelOnlyDestination(env);
assert(onlyCh.channelId === "@mosarmclub", "channel only id");
assert(onlyCh.chats.length === 0, "channel only has no chats");
assert(formatPublishDestinationsHint(onlyCh).includes("канал"), "hint mentions channel");

console.log("OK meeting-report-selftest");
