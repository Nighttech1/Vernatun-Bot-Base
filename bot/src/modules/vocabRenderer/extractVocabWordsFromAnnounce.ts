import type { AiEnvKeys } from "../../llm/keys.js";
import { runChatCompletion } from "../../llm/chatCompletion.js";
import { parseWeekWordsListJson, type WeekWordEntry } from "../../content/weekWordsTypes.js";
import { weekWordsToVocabEntries, type VocabWordEntry } from "./vocabWord.js";
import { VOCAB_BG_DEFAULT_BASE_PROMPT } from "../../llm/generateVocabBackground.js";
import {
  getVocabPostIntroPrompt,
  VOCAB_POST_INTRO_DEFAULT_PROMPT,
} from "../../llm/vocabPostIntroPrompt.js";

const MIN_IMAGE_PROMPT_LEN = 80;
const MAX_IMAGE_PROMPT_LEN = 3500;
const MIN_POST_INTRO_LEN = 12;
const MAX_POST_INTRO_LEN = 220;

function buildExtractSystem(styleRules: string, postIntroRules: string): string {
  return `Ты помощник армянского клуба «Вернатун».
По тексту последнего анонса встречи/урока клуба:
1) подбери РОВНО **10** разных слов или коротких словосочетаний на армянском для изучения;
2) напиши готовый **английский** imagePrompt для нейросети-картинки — сцена именно под тему этого анонса;
3) напиши короткое **русское** вводное предложение postIntro для Telegram-поста с двумя карточками слов.

Ответь ТОЛЬКО JSON без markdown:
{"theme":"краткая тема на русском (2–6 слов)","postIntro":"одно вводное предложение на русском","imagePrompt":"English image generation prompt...","entries":[{"hy":"...","tr":"...","ru":"..."}, ... ровно 10 элементов]}

Поля entries:
- hy — армянский алфавит Unicode (слово или короткое словосочетание)
- tr — латинская транскрипция, без армянских букв
- ru — русский перевод

Поле postIntro — строго следуй правилам ниже:
---
${postIntroRules.slice(0, 4000)}
---

Поле imagePrompt:
- язык: English only;
- опиши конкретную сцену под тему анонса (кто, где, что происходит, свет, композиция);
- мягкий армянский вайб допустим, но НЕ подменяй тему туристической открыткой (Ararat/market/Sevan), если тема другая;
- запрети любой текст на картинке (no letters, numbers, signage, captions, watermarks, logos);
- portrait illustration / painterly style; leave a calm central area for later text overlay (but do not draw text);
- учитывай правила стиля клуба ниже;
- длина примерно 400–2000 символов.

Правила стиля клуба (обязательно учесть в imagePrompt):
---
${styleRules.slice(0, 6000)}
---

Требования к entries:
- ровно 10 элементов;
- theme не пустой;
- без дубликатов по смыслу;
- hy содержит хотя бы одну армянскую букву;
- tr и ru не пустые;
- лексика связана с темой анонса;
- без политики и оскорблений.`;
}

/** Система для явной темы (кнопка «Изменить тему»), без опоры на текст анонса. */
function buildExtractForThemeSystem(styleRules: string, postIntroRules: string): string {
  return `Ты помощник армянского клуба «Вернатун».
Админ задал тему для карточек слов. По этой теме:
1) подбери РОВНО **10** разных слов или коротких словосочетаний на армянском для изучения;
2) напиши готовый **английский** imagePrompt — сцена именно под заданную тему;
3) напиши короткое **русское** вводное предложение postIntro для Telegram-поста с двумя карточками слов.

Ответь ТОЛЬКО JSON без markdown:
{"theme":"краткая тема на русском (2–6 слов, можно уточнить формулировку админа)","postIntro":"одно вводное предложение на русском","imagePrompt":"English image generation prompt...","entries":[{"hy":"...","tr":"...","ru":"..."}, ... ровно 10 элементов]}

Поля entries:
- hy — армянский алфавит Unicode (слово или короткое словосочетание)
- tr — латинская транскрипция, без армянских букв
- ru — русский перевод

Поле postIntro — строго следуй правилам ниже:
---
${postIntroRules.slice(0, 4000)}
---

Поле imagePrompt:
- язык: English only;
- сцена строго по заданной теме (не уходи в другую);
- мягкий армянский вайб допустим, но НЕ подменяй тему туристической открыткой (Ararat/market/Sevan), если тема другая;
- запрети любой текст на картинке (no letters, numbers, signage, captions, watermarks, logos);
- portrait illustration / painterly style; leave a calm central area for later text overlay (but do not draw text);
- учитывай правила стиля клуба ниже;
- длина примерно 400–2000 символов.

Правила стиля клуба (обязательно учесть в imagePrompt):
---
${styleRules.slice(0, 6000)}
---

Требования к entries:
- ровно 10 элементов;
- theme не пустой и соответствует заданной теме;
- без дубликатов по смыслу;
- hy содержит хотя бы одну армянскую букву;
- tr и ru не пустые;
- лексика строго по заданной теме;
- без политики и оскорблений.`;
}

function extractJsonObject(text: string): string | null {
  const t = text.trim();
  const fence = /^\`\`\`(?:json)?\s*([\s\S]*?)\`\`\`$/im.exec(t);
  const body = fence ? fence[1]!.trim() : t;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  return body.slice(start, end + 1);
}

export type ExtractVocabFromAnnounceResult =
  | {
      ok: true;
      theme: string;
      postIntro: string;
      imagePrompt: string;
      entries: WeekWordEntry[];
      words: VocabWordEntry[];
    }
  | { ok: false; error: string };

/** Разбор JSON ответа модели (для selftest без сети). */
export function parseVocabWordsFromAnnounceJson(raw: unknown): {
  theme: string;
  postIntro: string;
  imagePrompt: string;
  entries: WeekWordEntry[];
} | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const theme = typeof o.theme === "string" ? o.theme.trim() : "";
  if (!theme || theme.length > 120) return null;
  const postIntro = typeof o.postIntro === "string" ? o.postIntro.trim().replace(/\s+/g, " ") : "";
  if (postIntro.length < MIN_POST_INTRO_LEN || postIntro.length > MAX_POST_INTRO_LEN) return null;
  const imagePrompt = typeof o.imagePrompt === "string" ? o.imagePrompt.trim() : "";
  if (imagePrompt.length < MIN_IMAGE_PROMPT_LEN || imagePrompt.length > MAX_IMAGE_PROMPT_LEN) {
    return null;
  }
  const entries = parseWeekWordsListJson(o.entries);
  if (!entries) return null;
  return { theme, postIntro, imagePrompt, entries };
}

/** Есть ли в тексте дата/день встречи (запрещено во вводной фразе). */
export function vocabPostIntroMentionsMeetingDate(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  // `\b` в JS не видит кириллицу как word-char — не используем для дней/месяцев.
  if (/(^|[^\d])\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?(?!\d)/.test(t)) return true;
  if (/(^|[^\d])20\d{2}(?!\d)/.test(t)) return true;
  if (
    /\d{1,2}\s*(?:-?(?:го|е|ое|ье))?\s+(?:январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр)/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /(?:январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр)[а-яё]*\s+\d{1,2}/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /(?:понедельник|вторник|сред[ауые]|четверг|пятниц[а-яё]*|суббот[а-яё]*|воскресень[а-яё]*)/i.test(t)
  ) {
    return true;
  }
  if (/(?:сегодня|завтра|послезавтра)/i.test(t)) return true;
  if (/(?:^|[\s,;:])в\s+\d{1,2}[:.]\d{2}(?!\d)/i.test(t)) return true;
  return false;
}

function introSignalsLexiconForNextMeeting(text: string): boolean {
  const t = text.toLowerCase();
  const hasLex =
    /(?:слов|лексик|словар)/i.test(t) || /(?:повторите|выучите|разберите)\s+(?:эти\s+)?слов/i.test(t);
  const hasNext = /(?:следующ|наше[йя]|встреч|урок|заняти)/i.test(t);
  return hasLex && hasNext;
}

/** Убирает дамп слов / даты; иначе — безопасный fallback про лексику следующей встречи. */
export function sanitizeVocabPostIntro(
  intro: string,
  theme: string,
  words: readonly VocabWordEntry[],
): string {
  let t = intro.trim().replace(/\s+/g, " ");
  const themeSafe = theme.trim() || "встречи клуба";
  const fallback = `Лексика для нашей следующей встречи — слова по теме «${themeSafe}».`;
  if (t.length < MIN_POST_INTRO_LEN || t.length > MAX_POST_INTRO_LEN) return fallback;
  if (vocabPostIntroMentionsMeetingDate(t)) return fallback;
  if (!introSignalsLexiconForNextMeeting(t)) return fallback;
  for (const w of words) {
    const hy = w.armenian_word.trim();
    const tr = w.transcription.trim();
    const ru = w.russian_translation.trim();
    if (hy && t.includes(hy)) return fallback;
    if (tr.length >= 3 && new RegExp(`\\b${escapeReg(tr)}\\b`, "i").test(t)) return fallback;
    if (ru.length >= 3 && t.toLowerCase().includes(ru.toLowerCase())) return fallback;
  }
  if (/\|/.test(t) || /\d+\.\s*[\u0530-\u058F]/.test(t)) return fallback;
  return t;
}

function escapeReg(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stubImagePrompt(theme: string): string {
  return (
    `Vertical painterly illustration for Armenian club Vernatun. Scene about "${theme}": ` +
    `warm apricot-gold light, hospitable atmosphere, people in natural medium shot, calm center for overlay. ` +
    `No text, letters, numbers, signage, watermarks or logos anywhere.`
  );
}

function stubPostIntro(theme: string): string {
  return `Лексика для нашей следующей встречи — слова по теме «${theme}».`;
}

/** Ручная подпись админа перед публикацией (мягкая проверка длины). */
export function normalizeManualVocabPostIntro(text: string): { ok: true; text: string } | { ok: false; error: string } {
  const t = text.trim().replace(/\s+/g, " ");
  if (t.length < MIN_POST_INTRO_LEN) {
    return { ok: false, error: `Слишком коротко — минимум ${MIN_POST_INTRO_LEN} символов.` };
  }
  if (t.length > 1024) {
    return { ok: false, error: "Слишком длинно для подписи Telegram (макс. 1024)." };
  }
  return { ok: true, text: t };
}

export async function generateVocabPostIntro(
  keys: AiEnvKeys,
  theme: string,
  words: readonly VocabWordEntry[] = [],
): Promise<string> {
  const t = theme.trim() || "встречи клуба";
  if (process.env.VOCAB_SKIP_AI === "1" || process.env.SKIP_AI === "1") {
    return sanitizeVocabPostIntro(stubPostIntro(t), t, words);
  }
  const systemPrompt = (await getVocabPostIntroPrompt()).trim() || VOCAB_POST_INTRO_DEFAULT_PROMPT;
  const r = await runChatCompletion(keys, {
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: `Тема анонса/урока: ${t}\n\nНапиши только одно предложение postIntro.`,
      },
    ],
    max_tokens: 120,
    temperature: 0.7,
  });
  if (!r.ok) return sanitizeVocabPostIntro(stubPostIntro(t), t, words);
  return sanitizeVocabPostIntro(r.content.replace(/^["«]|["»]$/g, "").trim(), t, words);
}

export async function extractVocabWordsFromAnnounce(
  keys: AiEnvKeys,
  announceText: string,
  styleRules?: string,
): Promise<ExtractVocabFromAnnounceResult> {
  const trimmed = announceText.trim();
  if (trimmed.length < 20) {
    return {
      ok: false,
      error:
        "Текст последнего анонса слишком короткий или пустой. Сначала опубликуйте анонс встречи, затем снова «Создать картинку».",
    };
  }

  const rules = (styleRules?.trim() || VOCAB_BG_DEFAULT_BASE_PROMPT).slice(0, 6000);
  const postIntroRules =
    (await getVocabPostIntroPrompt()).trim() || VOCAB_POST_INTRO_DEFAULT_PROMPT;

  if (process.env.VOCAB_SKIP_AI === "1" || process.env.SKIP_AI === "1") {
    const stubHy = ["Բարև", "Շնորհակալություն", "Այո", "Ոչ", "Խնդրեմ", "Լավ", "Ջուր", "Հաց", "Գիրք", "Ընկեր"];
    const entries: WeekWordEntry[] = stubHy.map((hy, i) => ({
      hy,
      tr: `stub${i + 1}`,
      ru: `перевод ${i + 1}`,
    }));
    const theme = "Самопроверка (без ИИ)";
    const words = weekWordsToVocabEntries(entries);
    return {
      ok: true,
      theme,
      postIntro: sanitizeVocabPostIntro(stubPostIntro(theme), theme, words),
      imagePrompt: stubImagePrompt(theme),
      entries,
      words,
    };
  }

  const r = await runChatCompletion(keys, {
    messages: [
      { role: "system", content: buildExtractSystem(rules, postIntroRules) },
      {
        role: "user",
        content:
          "Текст последнего анонса клуба:\n\n" +
          trimmed.slice(0, 14_000) +
          (trimmed.length > 14_000 ? "\n\n[…]" : ""),
      },
    ],
    max_tokens: 2400,
    temperature: 0.45,
  });

  if (!r.ok) {
    return { ok: false, error: r.error };
  }

  const jsonStr = extractJsonObject(r.content);
  if (!jsonStr) {
    return { ok: false, error: "Модель вернула не JSON — попробуйте ещё раз." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr) as unknown;
  } catch {
    return { ok: false, error: "Не удалось разобрать JSON ответа модели." };
  }

  const ok = parseVocabWordsFromAnnounceJson(parsed);
  if (!ok) {
    return {
      ok: false,
      error:
        "В ответе модели нужны theme, postIntro, imagePrompt (≥80 символов) и entries из ровно 10 объектов hy/tr/ru.",
    };
  }

  const words = weekWordsToVocabEntries(ok.entries);
  return {
    ok: true,
    theme: ok.theme,
    postIntro: sanitizeVocabPostIntro(ok.postIntro, ok.theme, words),
    imagePrompt: ok.imagePrompt,
    entries: ok.entries,
    words,
  };
}

/**
 * Подбор 10 слов + imagePrompt + postIntro по явной теме (кнопка «Изменить тему»).
 */
export async function extractVocabWordsForTheme(
  keys: AiEnvKeys,
  themeInput: string,
  styleRules?: string,
): Promise<ExtractVocabFromAnnounceResult> {
  const themeAsk = themeInput.trim().replace(/\s+/g, " ");
  if (themeAsk.length < 2) {
    return { ok: false, error: "Тема слишком короткая — напишите 2–6 слов." };
  }
  if (themeAsk.length > 120) {
    return { ok: false, error: "Тема слишком длинная — уложитесь примерно в 120 символов." };
  }

  const rules = (styleRules?.trim() || VOCAB_BG_DEFAULT_BASE_PROMPT).slice(0, 6000);
  const postIntroRules =
    (await getVocabPostIntroPrompt()).trim() || VOCAB_POST_INTRO_DEFAULT_PROMPT;

  if (process.env.VOCAB_SKIP_AI === "1" || process.env.SKIP_AI === "1") {
    const stubHy = ["Բարև", "Շնորհակալություն", "Այո", "Ոչ", "Խնդրեմ", "Լավ", "Ջուր", "Հաց", "Գիրք", "Ընկեր"];
    const entries: WeekWordEntry[] = stubHy.map((hy, i) => ({
      hy,
      tr: `stub${i + 1}`,
      ru: `перевод ${i + 1}`,
    }));
    const words = weekWordsToVocabEntries(entries);
    return {
      ok: true,
      theme: themeAsk.slice(0, 80),
      postIntro: sanitizeVocabPostIntro(stubPostIntro(themeAsk), themeAsk, words),
      imagePrompt: stubImagePrompt(themeAsk),
      entries,
      words,
    };
  }

  const r = await runChatCompletion(keys, {
    messages: [
      { role: "system", content: buildExtractForThemeSystem(rules, postIntroRules) },
      {
        role: "user",
        content: `Тема для карточек слов (строго по ней):\n\n${themeAsk}`,
      },
    ],
    max_tokens: 2400,
    temperature: 0.45,
  });

  if (!r.ok) {
    return { ok: false, error: r.error };
  }

  const jsonStr = extractJsonObject(r.content);
  if (!jsonStr) {
    return { ok: false, error: "Модель вернула не JSON — попробуйте ещё раз." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr) as unknown;
  } catch {
    return { ok: false, error: "Не удалось разобрать JSON ответа модели." };
  }

  const ok = parseVocabWordsFromAnnounceJson(parsed);
  if (!ok) {
    return {
      ok: false,
      error:
        "В ответе модели нужны theme, postIntro, imagePrompt (≥80 символов) и entries из ровно 10 объектов hy/tr/ru.",
    };
  }

  const words = weekWordsToVocabEntries(ok.entries);
  /** Сохраняем формулировку админа, если модель чуть ушла в сторону. */
  const theme = themeAsk.length <= 80 ? themeAsk : ok.theme;
  return {
    ok: true,
    theme,
    postIntro: sanitizeVocabPostIntro(ok.postIntro, theme, words),
    imagePrompt: ok.imagePrompt,
    entries: ok.entries,
    words,
  };
}
