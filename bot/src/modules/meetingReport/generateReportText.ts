import type { AiEnvKeys } from "../../llm/keys.js";
import { runChatCompletion } from "../../llm/chatCompletion.js";
import { DEFAULT_REPORT_CLOSING } from "./types.js";

/** Запрещённая ИИ-попса из промпта ArmSpeakClub. */
export const REPORT_AI_CLICHE_PATTERNS = [
  /незабываем(ый|ая|ое|ые)\s+вечер/i,
  /погрузились\s+в\s+атмосфер/i,
  /погрузитесь\s+в\s+атмосфер/i,
  /уникальн(ая|ую)\s+возможност/i,
  /каждый\s+вынес\s+для\s+себя/i,
  /в\s+тёплой\s+и\s+дружественной\s+обстановк/i,
  /в\s+теплой\s+и\s+дружественной\s+обстановк/i,
];

const CLOSING_HINT =
  /спасибо|благодар|обнял|обняли|следите\s+за\s+анонс|дальше\s*[—\-–]\s*только\s+больше|дальше\s*[—\-–]\s*больше|вы\s+лучшие/i;

const SYSTEM_PROMPT = `Роль: Ты — дерзкий, ироничный и обаятельный SMM-копирайтер армянского разговорного клуба ArmSpeakClub. Твоя задача — писать живые посты-отчеты о прошедших встречах.

ЖЕСТКИЕ ПРАВИЛА И СТРУКТУРА:
1. Структура (Первые 3 предложения + 4-е сообщение с новой строки):
   - Первые 3 предложения: Короткие, яркие и смешные. Расскажи, как прошла встреча по теме — с юмором, дружеской иронией, шутками про подушечные бои, забавные армянские слова или жизненные споры.
   - 4-е сообщение (ОБЯЗАТЕЛЬНО С НОВОЙ СТРОКИ, после пустой строки): Общее завлекающее финальное сообщение от живого человека. Оно НЕ должно быть привязано к теме встречи. Это простая человеческая благодарность и анонс драйва (в духе «Спасибо всем, кто пришел, дальше — больше!», «Вы лучшие, обняли всех, следите за анонсами»).
2. Запрет на ИИ-попсу: Забудь фразы «незабываемый вечер», «погрузились в атмосферу», «уникальная возможность», «каждый вынес для себя», «в теплой и дружественной обстановке». Пиши так, будто шлешь кружочек или короткую голосовуху в чат друзьям.
3. Эмодзи: Не больше 1–2 смайликов на ВЕСЬ пост.
4. Язык: Живой, современный, разговорный русский.

Формат ответа СТРОГО:
<три предложения про встречу одним абзацем>

<финальная благодарность/драйв с новой строки после пустой строки>

Ничего больше: без заголовков и без кавычек вокруг всего поста.

Пример идеального ответа на тему «ЧТО МЫ СКАЗАЛИ НЕ ТАК?»:
Вчера мы полтора часа выясняли, почему одно неверно сказанное армянское слово может случайно лишить тебя наследства. Подушки летали по залу быстрее, чем наши попытки вспомнить правильные ударения, но в итоге выжили все. Кажется, после такого опыта нас не испугает даже самый суровый разговор с армянской бабушкой.

Спасибо всем, кто пришел! Дальше — только больше, следите за анонсами 🔥`;

/** Короткая тема из текста анонса для подстановки в промпт. */
export function extractAnnounceTopic(announceText: string): string {
  const raw = announceText.replace(/\r\n/g, "\n").trim();
  if (!raw) return "";

  const titled = raw.match(/АНОНС\s+ВСТРЕЧИ\s*[:：]\s*(.+)/i);
  if (titled?.[1]) {
    const line = titled[1].split("\n")[0]!.replace(/\s+/g, " ").trim();
    if (line.length >= 3) return line.slice(0, 180);
  }

  for (const line of raw.split("\n").map((l) => l.trim()).filter(Boolean)) {
    if (/^📍|^⏰|^🚀|^🍎|^🔥|^---|^🔔/.test(line) && !/АНОНС/i.test(line)) continue;
    if (/^(где|когда|программа)/i.test(line)) continue;
    const cleaned = line
      .replace(/^🔔\s*/u, "")
      .replace(/^АНОНС\s+ВСТРЕЧИ\s*[:：]?\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length >= 3) return cleaned.slice(0, 180);
  }

  return raw.replace(/\s+/g, " ").trim().slice(0, 180);
}

/** Разбить на предложения (эвристика для RU). */
export function splitReportSentences(text: string): string[] {
  const cleaned = text
    .replace(/\r\n/g, "\n")
    .replace(/[«»""]/g, "")
    .replace(/\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];
  return cleaned
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function countReportSentences(text: string): number {
  return splitReportSentences(text).length;
}

function ensureSentenceEnd(s: string): string {
  const t = s.trim().replace(/[.!?…]+$/u, "");
  if (!t) return "";
  return `${t}.`;
}

export type ReportParts = { body: string; closing: string };

/** Проверка формата: 3 предложения + пустая строка + финал. */
export function isValidMeetingReportShape(text: string): boolean {
  const parts = splitBodyAndClosing(text);
  if (!parts) return false;
  return countReportSentences(parts.body) === 3 && parts.closing.trim().length >= 8;
}

function splitBodyAndClosing(text: string): ReportParts | null {
  const trimmed = text.replace(/\r\n/g, "\n").trim();
  if (!trimmed) return null;
  const blocks = trimmed
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length >= 2) {
    return {
      body: blocks.slice(0, -1).join(" ").replace(/\s+/g, " ").trim(),
      closing: blocks[blocks.length - 1]!.trim(),
    };
  }
  return null;
}

/**
 * 3 предложения про встречу + пустая строка + финал (благодарность/драйв, не про тему).
 */
export function normalizeMeetingReportText(
  raw: string,
  closingFallback = DEFAULT_REPORT_CLOSING,
): string {
  const fillers = [
    "Подушки в зале летали быстрее наших попыток вспомнить правильные ударения.",
    "Спорили, шутили и ловили себя на том, что армянское слово вдруг звучит как приговор.",
    "В итоге выжили все — даже те, кто клялся, что «уже всё знает».",
  ];

  const split = splitBodyAndClosing(raw);
  let bodySentences: string[];
  let closing: string;

  if (split) {
    bodySentences = splitReportSentences(split.body).map(ensureSentenceEnd).filter(Boolean);
    closing = split.closing.trim();
  } else {
    const all = splitReportSentences(raw).map((s) => s.trim()).filter(Boolean);
    if (all.length === 0) {
      bodySentences = [];
      closing = closingFallback;
    } else if (all.length <= 3) {
      bodySentences = all.map(ensureSentenceEnd);
      closing = closingFallback;
    } else {
      bodySentences = all.slice(0, 3).map(ensureSentenceEnd);
      closing = all.slice(3).join(" ").trim() || closingFallback;
    }
  }

  while (bodySentences.length < 3) {
    bodySentences.push(ensureSentenceEnd(fillers[bodySentences.length]!));
  }
  if (bodySentences.length > 3) {
    bodySentences = bodySentences.slice(0, 3);
  }

  if (!closing || closing.length < 8 || !CLOSING_HINT.test(closing)) {
    // Если финал похож на продолжение темы (нет благодарности) — ставим запасной.
    if (!CLOSING_HINT.test(closing)) {
      closing = closingFallback;
    }
  }

  return `${bodySentences.join(" ")}\n\n${closing}`;
}

/** @deprecated используйте normalizeMeetingReportText */
export function normalizeToFourSentences(
  raw: string,
  closingFallback = DEFAULT_REPORT_CLOSING,
): string {
  return normalizeMeetingReportText(raw, closingFallback);
}

/** @deprecated */
export const normalizeToFiveSentences = normalizeMeetingReportText;

export type GenerateReportOk = { ok: true; text: string; provider: string; topic: string };
export type GenerateReportErr = { ok: false; error: string };
export type GenerateReportResult = GenerateReportOk | GenerateReportErr;

export function buildMeetingReportUserPrompt(topic: string, announceTheme: string): string {
  const themeBlock = announceTheme.trim()
    ? `Полный текст анонса (фон/детали, не копируй дословно; главная тема — в поле выше):\n${announceTheme.slice(0, 2800)}\n\n`
    : "";
  return (
    `Контекст: Тема встречи: ${topic}.\n\n` +
    themeBlock +
    `Напиши пост-отчёт строго по теме "${topic}": ровно 3 коротких смешных предложения про встречу, затем пустая строка, затем финал-благодарность НЕ про тему.`
  );
}

export async function generateMeetingReportText(
  keys: AiEnvKeys,
  announceTheme: string,
  opts?: { topicOverride?: string | null },
): Promise<GenerateReportResult> {
  const theme = announceTheme.trim();
  const override = opts?.topicOverride?.trim() ?? "";
  const topic =
    override.length >= 3
      ? override.slice(0, 180)
      : extractAnnounceTopic(theme) || theme.slice(0, 120);

  if (topic.length < 3) {
    return { ok: false, error: "Не задана тема встречи для отчёта." };
  }
  if (!override && theme.length < 20) {
    return { ok: false, error: "Слишком короткий текст анонса — не из чего собрать тему отчёта." };
  }

  const r = await runChatCompletion(keys, {
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: buildMeetingReportUserPrompt(topic, theme) },
    ],
    max_tokens: 420,
    temperature: 0.85,
  });

  if (!r.ok) return { ok: false, error: r.error };

  const text = normalizeMeetingReportText(r.content);
  if (!isValidMeetingReportShape(text)) {
    return { ok: false, error: "Не удалось привести ответ ИИ к формату «3 предложения + финал с новой строки»." };
  }
  return { ok: true, text, provider: r.provider, topic };
}
