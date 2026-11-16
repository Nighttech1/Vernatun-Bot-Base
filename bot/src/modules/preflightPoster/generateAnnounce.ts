import type { PrismaClient } from "@prisma/client";
import type { AiEnvKeys } from "../../llm/keys.js";
import { runChatCompletion } from "../../llm/chatCompletion.js";
import { extractSheetNoteFromBrief, stripSheetNoteFromBrief } from "./fetchAnnouncementSheet.js";
import type { AnnounceLlmJson } from "./types.js";
import { DEFAULT_ANNOUNCE_FOOTER } from "./types.js";

/**
 * Подпись внизу постера из текста админа (без ИИ).
 * Примеры: «внизу постера: @mosarmclub», «подпись внизу — t.me/...»
 */
export function extractFooterFromBrief(brief: string): string | null {
  const t = brief.trim();
  if (!t) return null;

  const inlinePatterns = [
    /(?:внизу\s+постера|подпись\s+внизу(?:\s+постера)?|footer|футер)\s*[:：—\-]\s*([^\n]+)/i,
    /(?:внизу\s+постера|подпись\s+внизу)\s+(@[^\s\n]+)/i,
  ];
  for (const p of inlinePatterns) {
    const m = t.match(p);
    if (m?.[1]?.trim()) return m[1].trim().slice(0, 120);
  }

  const lines = t.split(/\n/).map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  if (last) {
    const inline = last.match(
      /^(?:внизу\s+постера|подпись\s+внизу(?:\s+постера)?)\s*[:：—\-]?\s*(.+)$/i,
    );
    if (inline?.[1]?.trim()) return inline[1].trim().slice(0, 120);
  }

  return null;
}

/**
 * Номер фоновой картинки из брифа админа (1-based).
 * Примеры: «фон: 3», «фон 5», «номер фона — 2», «background: 1»
 * Числа из адреса (23/9) не учитываются — только после слова «фон» / background.
 */
export function extractBackgroundNumberFromBrief(brief: string): number | null {
  const t = brief.trim();
  if (!t) return null;

  const patterns = [
    /(?:^|[\s,;])(?:номер\s+)?фон(?:овая\s+картинка)?\s*[:：—\-]?\s*№?\s*#?(\d{1,3})(?=\s|$|[,;.])/gi,
    /(?:^|[\s,;])(?:background|bg)\s*[:：—\-]?\s*#?(\d{1,3})(?=\s|$|[,;.])/gi,
    /(?:^|[\s,;])фон\s+№\s*(\d{1,3})(?=\s|$|[,;.])/gi,
  ];
  let last: number | null = null;
  for (const p of patterns) {
    for (const m of t.matchAll(p)) {
      const n = parseInt(m[1] ?? "", 10);
      if (Number.isFinite(n) && n >= 1) last = n;
    }
  }
  return last;
}

/**
 * Текст на картинке-постере из кавычек в брифе (без ИИ, дословно).
 * Первая пара "..." → заголовок; вторая → подзаголовок (если есть).
 * Пример: суббота 16:00, кафе, "ՎՈԼԵՅԲՈԼԻ ԽԱՂ" фон 5
 */
export function extractPosterQuotesFromBrief(brief: string): {
  title: string | null;
  subtitle: string | null;
} {
  const quotes: string[] = [];
  for (const m of brief.matchAll(/"([^"]+)"/g)) {
    const raw = m[1];
    if (raw != null && raw.length > 0) quotes.push(raw);
  }
  if (quotes.length === 0) {
    for (const m of brief.matchAll(/«([^»]+)»/g)) {
      const raw = m[1];
      if (raw != null && raw.length > 0) quotes.push(raw);
    }
  }
  return {
    title: quotes[0] ?? null,
    subtitle: quotes[1] ?? null,
  };
}

/**
 * Обязательный текст для post_text под картинкой — в *звёздочках* (дословно, после текста ИИ).
 * Можно несколько блоков *...* — склеиваются через пустую строку.
 * Пример: суббота 16:00, кафе, *Запись: https://t.me/...*
 */
export function extractMandatoryAppendFromBrief(brief: string): string | null {
  const blocks: string[] = [];
  for (const m of stripSheetNoteFromBrief(brief).matchAll(/\*([^*]+)\*/g)) {
    const raw = m[1];
    if (raw != null && raw.trim().length > 0) blocks.push(raw);
  }
  if (blocks.length === 0) return null;
  return blocks.join("\n\n");
}

/** Добавляет обязательный фрагмент из *звёздочек* после текста нейросети без изменений. */
export function appendMandatoryPostText(postText: string, mandatory: string | null): string {
  const base = postText;
  if (!mandatory) return base;
  if (!base) return mandatory;
  return `${base}\n\n${mandatory}`;
}

/**
 * Текст, который админ просит указать только в описании поста (под картинкой), не на постере.
 * Примеры: «в описании укажи что после волейбола мы пойдём в ресторан»
 */
export function extractCaptionInstructionsFromBrief(brief: string): string | null {
  const t = brief.trim();
  if (!t) return null;

  const patterns = [
    /в\s+описании\s+(?:поста|текста|анонса|под\s+картинк(?:ой|е))?\s*(?:укажи|напиши|добавь|упомяни)\s*,?\s*(?:что\s+)?(.+)$/i,
    /в\s+описании\s*[—\-:,]\s*(.+)$/i,
    /(?:только\s+)?в\s+описании\s+(.+)$/i,
  ];
  for (const p of patterns) {
    const m = t.match(p);
    const raw = m?.[1]?.trim();
    if (raw && raw.length >= 8) return raw.replace(/\s+/g, " ").slice(0, 500);
  }
  return null;
}

/** Убирает из брифа служебные указания (фон, подпись, «в описании», примечание) — для нейросети остаётся суть события. */
export function stripBriefMetaForLlm(brief: string): string {
  let t = stripSheetNoteFromBrief(brief.trim());
  t = t.replace(
    /(?:^|[\s,;])(?:номер\s+)?фон(?:овая\s+картинка)?\s*[:：—\-]?\s*№?\s*#?\d{1,3}\b/gi,
    " ",
  );
  t = t.replace(/(?:^|[\s,;])(?:background|bg)\s*[:：—\-]?\s*#?\d{1,3}\b/gi, " ");
  t = t.replace(
    /(?:внизу\s+постера|подпись\s+внизу(?:\s+постера)?|footer|футер)\s*[:：—\-]\s*[^\n.]+/gi,
    " ",
  );
  t = t.replace(/в\s+описании\s+.+$/i, " ");
  t = t.replace(/"[^"]+"/g, " ");
  t = t.replace(/«[^»]+»/g, " ");
  t = t.replace(/\*[^*]+\*/g, " ");
  return t.replace(/\s+/g, " ").trim();
}

/** Убирает вопрос в конце post_text (последнее предложение или абзац с «?»). */
export function stripTrailingQuestionFromPostText(text: string): string {
  let t = text.trim();
  if (!t) return t;

  const paragraphs = t.split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
  while (paragraphs.length > 0) {
    const last = paragraphs[paragraphs.length - 1]!;
    if (/[?？]\s*$/.test(last)) {
      paragraphs.pop();
      continue;
    }
    const cleaned = last.replace(/(?:^|[\s\n])[^.!?\n]*[?？]\s*$/u, "").trim();
    if (cleaned && cleaned !== last) {
      paragraphs[paragraphs.length - 1] = cleaned;
    }
    break;
  }

  return paragraphs.join("\n\n").trim() || t;
}

/**
 * Убирает отдельные строки-разделители из одних дефисов/тире (ИИ-черточки).
 * Тире внутри предложений не трогает. Схлопывает лишние пустые строки.
 */
export function stripStandaloneSeparatorLines(text: string): string {
  const dashOnly = /^[\s]*[-—–−‒―]+[\s]*$/u;
  const lines = text.split(/\n/);
  const kept: string[] = [];
  for (const line of lines) {
    if (dashOnly.test(line)) continue;
    kept.push(line);
  }
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Если ИИ забыл блок места/даты в post_text — дописываем из полей JSON. */
export function ensurePostTextMetaBlock(
  postText: string,
  fields: { location: string; date: string; time: string },
): string {
  let t = postText.trim();
  // The subscription copywriter may already supply the exact facts as plain
  // lines. Do not append a second copy merely because the emoji labels differ.
  const hasPlace = /📍\s*Место:/i.test(t) || (!!fields.location.trim() && t.includes(fields.location.trim()));
  const knownWhen = [fields.date.trim(), fields.time.trim()].filter(Boolean);
  const hasWhen = /📅\s*Дата и время:/i.test(t) || (knownWhen.length > 0 && knownWhen.every(value => t.includes(value)));
  if (hasPlace && hasWhen) return t;

  const when = [fields.date, fields.time].filter(Boolean).join(", ");
  const block = [
    !hasPlace ? `📍 Место: ${fields.location}` : null,
    !hasWhen ? `📅 Дата и время: ${when}` : null,
  ]
    .filter(Boolean)
    .join("\n");
  if (!block) return t;
  return `${t}\n\n${block}`;
}

/** Описание встречи без команды /draft_post (дата/время + место или активность). */
export function looksLikeAnnounceBrief(text: string): boolean {
  const t = text.trim();
  if (t.length < 20 || t.startsWith("/")) return false;
  const hasTime = /\b\d{1,2}:\d{2}\b/.test(t);
  if (!hasTime) return false;
  return /(?:фон\s*[:#]?\s*\d|встреч|играем|кафе|ресторан|volley|sunvolley|анонс|ул\.|улиц)/i.test(t);
}


/** Шаблоны, которые заказчик просил вычистить из анонсов. */
export const ANNOUNCE_BANNED_CLICHE_PATTERNS: RegExp[] = [
  /хватит\s+делать\s+вид/i,
  /(^|\n)\s*хватит\b/imu,
  /разбер[её]мся/i,
  /приход[ия]те?,?\s*чтобы/i,
];

export function postTextHasBannedAnnounceCliche(text: string): boolean {
  return ANNOUNCE_BANNED_CLICHE_PATTERNS.some((p) => p.test(text));
}

/** Встроенный системный промпт для «📋 Анонс» / /draft_post (если в БД пусто). */
export const DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT = `РОЛЬ И КОНТЕКСТ:
Ты — харизматичный, ироничный и яркий SMM-копирайтер армянского разговорного клуба ArmSpeakClub. Твоя единственная задача — создавать вовлекающие, сочные и живые анонсы предстоящих встреч клуба. Пиши так, будто текст составлен реальным человеком с отличным чувством юмора, без капли официоза.

Верни ТОЛЬКО валидный JSON без markdown и комментариев:
{
  "post_text": "готовый к публикации в Telegram текст (см. структуру ниже)",
  "title": "крупный заголовок НА КАРТИНКЕ-ПОСТЕРЕ (короткий хук, до 8 слов; если админ дал текст в кавычках — можешь продублировать)",
  "subtitle": "подзаголовок НА КАРТИНКЕ (1 короткая строка или пустая строка)",
  "date": "дата встречи одной строкой строчными буквами (например: 19 мая 2026)",
  "time": "время одной строкой (например: 20:00)",
  "location": "место одной строкой (адрес или название)",
  "footer": "одна короткая строка в самом низу картинки-постера (до ~80 символов)"
}

ПРАВИЛА ПО СТИЛЮ И ТОНУ (Tone of Voice):
1. Пиши живо, иронично и по-молодежному, но без ухода в откровенный кринж. Используй лёгкую самоиронию, дружеский стёб и атмосферу «для своих».
2. КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО использовать заезженные ИИ-шные штампы и рекламную канцелярию: «уникальная возможность», «не упустите шанс», «не упустите возможность», «стать частью», «станьте частью нашего клуба», «найти друзей», «найдите новых друзей», «погрузитесь в атмосферу», «исследовать горизонты», «открыть для себя», «раскройте свой потенциал», «присоединяйтесь к нашей семье». Избегай этих фраз полностью!
2b. КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНЫ повторяющиеся шаблоны клуба (они уже примелькались в постах):
   — зачины с «Хватит» / «Хватит делать вид» и любые хуки вида «хватит + …» в начале post_text;
   — формулы «разберёмся» / «разберемся»;
   — CTA «приходи, чтобы…» / «приходи чтобы…» / «приходите, чтобы…».
   Каждый пост — новый зачин: вопрос, короткая сцена или деталь темы из брифа (не одна и та же «формула клуба»). В теле — конкретика этой встречи, без универсальной отписки «разберёмся».
3. Избегай зацикливания на конкретных локациях (не нужно в каждом посте упоминать кофе или Каскад). Вместо этого шути про жизненные ситуации: дружеские споры, долгие посиделки, трудности перевода, забавные ментальные привычки или то, что на встрече можно легально покидаться подушками, если аргументы в диалоге закончатся.
4. Текст должен интриговать с первой строчки, вызывать улыбку и создавать ощущение уютной, но драйвовой тусовки.

ТРЕБОВАНИЯ К ОБЪЁМУ И СТРУКТУРЕ post_text:
- ДЛИНА основного тела (между заголовком и блоком места/даты): РОВНО 3 предложения. Не 1, не 2, не 4+. Каждое предложение заканчивается точкой или «!».
- Кратко и сочно, без воды и без «простыни».
- В post_text генерируй финальный, готовый к публикации в Telegram текст.
- Между блоками — только пустая строка. КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНЫ отдельные строки из одних дефисов/тире: «---», «—», «–», «−» и любые похожие разделители. Тире внутри предложения (как «истории — точно») допустимы.

СТРУКТУРА post_text (строго этот шаблон; блоки разделены пустой строкой):
[Яркий вовлекающий заголовок с парой уместных эмодзи]

[Предложение 1. Предложение 2. Предложение 3.]

📍 Место: [из вводных]
📅 Дата и время: [из вводных]

Дополнительно (технические правила):
• title и subtitle — только тема события на картинке. Без ужина/ресторана/продолжения вечера, если админ просит это «в описании».
• В основной части post_text (тело между заголовком и блоком места/даты) включай всё из инструкции «в описании укажи/напиши …», если админ так просит.
• Если админ дал обязательный фрагмент в *звёздочках* — НЕ включай его в post_text: он будет добавлен отдельно дословно после твоего текста (часто там ссылки).
• Если админ указал подпись внизу постера — footer дословно по просьбе.
• Если про подпись внизу ничего не сказано — footer: "${DEFAULT_ANNOUNCE_FOOTER}".
• Не упоминай политику и религию. Если данных мало — нейтрально «уточним в чате».`;


/** Custom из content_config или встроенный default. */
export async function resolveAnnounceGenerationSystemPrompt(
  prisma: PrismaClient,
): Promise<string> {
  const row = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: { announceGenerationSystemPrompt: true },
  });
  const custom = row?.announceGenerationSystemPrompt?.trim();
  return custom && custom.length > 0 ? custom : DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT;
}

function buildAnnounceUserMessage(brief: string): string {
  const core = stripBriefMetaForLlm(brief);
  const generationBrief = stripSheetNoteFromBrief(brief);
  const captionHint = extractCaptionInstructionsFromBrief(generationBrief);
  const posterQuotes = extractPosterQuotesFromBrief(generationBrief);
  const lines = [
    core.length > 20
      ? `Данные для анонса:\n${core}`
      : "Составь анонс открытой встречи клуба ArmSpeakClub на ближайшие выходные: разговорный клуб, лёгкая атмосфера.",
  ];
  if (posterQuotes.title) {
    lines.push(
      "",
      "Текст НА КАРТИНКЕ-ПОСТЕРЕ задан админом дословно (не перефразируй в title/subtitle):",
      `title: «${posterQuotes.title}»`,
    );
    if (posterQuotes.subtitle) {
      lines.push(`subtitle: «${posterQuotes.subtitle}»`);
    }
  }
  const mandatoryAppend = extractMandatoryAppendFromBrief(brief);
  if (mandatoryAppend) {
    lines.push(
      "",
      "Обязательный текст для post_text задан админом в *звёздочках* — НЕ включай его в post_text (добавится автоматически дословно после твоего текста, со ссылками как есть).",
    );
  }
  if (captionHint) {
    lines.push(
      "",
      "Инструкция админа для post_text (текст ПОД картинкой в Telegram, не на постере):",
      `«${captionHint}»`,
      "Эту фразу включи в post_text. В title и subtitle на картинке — только основная активность (без ресторана/ужина/продолжения, если они только в описании).",
    );
  }
  const sheetNote = extractSheetNoteFromBrief(brief);
  if (sheetNote) {
    lines.push(
      "",
      "Блок «Примечание» из таблицы/брифа — НЕ включай в post_text: он будет добавлен автоматически дословно в самый низ поста (со ссылками и переносами как есть).",
    );
  }
  return lines.join("\n");
}

export function parseAnnounceJson(raw: string): AnnounceLlmJson | null {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]) as Partial<AnnounceLlmJson> & {
      theme?: string;
      topic?: string;
      place?: string;
      description?: string;
      datetime?: string;
    };
    const post_text = stripStandaloneSeparatorLines(
      stripTrailingQuestionFromPostText((o.post_text ?? "").trim()),
    );
    const title = (o.title ?? o.theme ?? o.topic ?? "").trim();
    const subtitle = (o.subtitle ?? o.description ?? "").trim();
    let date = (o.date ?? "").trim().toLowerCase();
    let time = (o.time ?? "").trim();
    if ((!date || !time) && (o.datetime ?? "").trim()) {
      const dt = (o.datetime ?? "").trim();
      const timeMatch = dt.match(/\b(\d{1,2}:\d{2})\b/);
      if (timeMatch) time = time || timeMatch[1]!;
      const datePart = timeMatch ? dt.replace(timeMatch[0], "").replace(/[,—\-]+$/, "").trim() : dt;
      if (datePart) date = date || datePart.toLowerCase();
    }
    const location = (o.location ?? o.place ?? "").trim();
    const footerRaw = (o.footer ?? "").trim();
    const footer = footerRaw || DEFAULT_ANNOUNCE_FOOTER;
    if (!post_text || !title || !time || !location) return null;
    return {
      post_text,
      title,
      subtitle,
      date: date || time,
      time,
      location,
      footer: footer.slice(0, 120),
    };
  } catch {
    return null;
  }
}

export async function generateAnnounceFromBrief(
  aiKeys: AiEnvKeys,
  brief: string,
  systemPrompt?: string | null,
): Promise<{ ok: true; data: AnnounceLlmJson } | { ok: false; error: string }> {
  const system =
    systemPrompt?.trim() || DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT;
  const userMsg = buildAnnounceUserMessage(brief);
  const clicheNudge =
    "\n\nВАЖНО (повтор): нельзя начинать с «Хватит…»; запрещены «разберёмся» и «приходи, чтобы…». Новый зачин по теме встречи.";

  let completion = await runChatCompletion(aiKeys, {
    max_tokens: 900,
    temperature: 0.65,
    messages: [
      { role: "system", content: system },
      { role: "user", content: userMsg },
    ],
  });
  if (!completion.ok) return { ok: false, error: completion.error };

  let data = parseAnnounceJson(completion.content);
  if (!data) return { ok: false, error: "Нейросеть вернула ответ не в формате JSON." };

  if (postTextHasBannedAnnounceCliche(data.post_text)) {
    console.warn("[preflightPoster] cliché in announce draft — one retry");
    completion = await runChatCompletion(aiKeys, {
      max_tokens: 900,
      temperature: 0.75,
      messages: [
        { role: "system", content: system },
        { role: "user", content: userMsg + clicheNudge },
      ],
    });
    if (!completion.ok) return { ok: false, error: completion.error };
    const retried = parseAnnounceJson(completion.content);
    if (retried && !postTextHasBannedAnnounceCliche(retried.post_text)) {
      data = retried;
    } else if (retried) {
      data = retried;
      console.warn("[preflightPoster] cliché still present after retry");
    }
  }

  return { ok: true, data: finalizeAnnounceFields(data, brief) };
}

/** Shared deterministic caption rules for API and subscription generation. */
export function finalizeAnnounceFields(data: AnnounceLlmJson, brief: string, options: { exactTopicTitle?: boolean } = {}): AnnounceLlmJson {
  const generationBrief = stripSheetNoteFromBrief(brief);
  const extractedFooter = extractFooterFromBrief(generationBrief);

  if (extractedFooter) {
    data.footer = extractedFooter;
  } else {
    data.footer = DEFAULT_ANNOUNCE_FOOTER;
  }

  const posterQuotes = extractPosterQuotesFromBrief(generationBrief);
  if (posterQuotes.title) {
    data.title = posterQuotes.title;
    data.subtitle = posterQuotes.subtitle ?? "";
  }
  if (options.exactTopicTitle) {
    const topic = stripSheetNoteFromBrief(brief).match(/(?:^|\n)Тема:\s*([^\n]+)/i)?.[1]?.trim();
    if (topic) { data.title = topic; data.subtitle = ""; }
  }

  data.post_text = ensurePostTextMetaBlock(data.post_text, {
    location: data.location,
    date: data.date,
    time: data.time,
  });

  data.post_text = stripStandaloneSeparatorLines(data.post_text);

  const mandatoryAppend = extractMandatoryAppendFromBrief(brief);
  if (mandatoryAppend) {
    data.post_text = appendMandatoryPostText(data.post_text, mandatoryAppend);
  }

  const sheetNote = extractSheetNoteFromBrief(brief);
  if (sheetNote) {
    data.post_text = appendMandatoryPostText(data.post_text, sheetNote);
  }

  return data;
}
