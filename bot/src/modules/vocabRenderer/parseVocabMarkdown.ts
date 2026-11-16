import type { VocabWordEntry } from "./vocabWord.js";

export type ParsedVocabTopic = {
  /** Заголовок как в файле (после снятия #). */
  title: string;
  /** Нормализованный ключ для поиска. */
  key: string;
  words: VocabWordEntry[];
};

export type ParseVocabMarkdownResult = {
  topics: ParsedVocabTopic[];
  totalWords: number;
  warnings: string[];
};

/** Нормализация названия темы для сопоставления с вводом Картеля. */
export function normalizeTopicKey(title: string): string {
  return canonicalTopicTitle(title)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[«»"'`]/g, "");
}

/** Единое отображаемое имя темы (например «Школа (Слова)» → «Школа»). */
export function canonicalTopicTitle(raw: string): string {
  return raw
    .trim()
    .replace(/\s*\(Слова\)\s*$/iu, "")
    .replace(/\s*\(слова\)\s*$/iu, "")
    .trim();
}

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const LIST_PREFIX_RE = /^[-*•]\s+/;

/** Строка слова: «арм | транск | перевод» или таблица | a | b | c | */
function parseWordLine(line: string): VocabWordEntry | null {
  let s = line.trim();
  if (!s || s.startsWith("```")) return null;
  s = s.replace(LIST_PREFIX_RE, "");
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);

  const parts = s.split("|").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 3) return null;

  // Пропуск заголовков таблицы
  const joined = parts.join(" ").toLowerCase();
  if (
    /армян/i.test(joined) &&
    (/транск|trans/i.test(joined) || /рус/i.test(joined))
  ) {
    return null;
  }

  const [armenian_word, transcription, ...rest] = parts;
  const russian_translation = rest.join(" | ").trim();
  if (!armenian_word || !transcription || !russian_translation) return null;

  return { armenian_word, transcription, russian_translation };
}

/**
 * Разбор одного .md: заголовки (# …) — темы, под каждым — строки слов через «|».
 */
export function parseVocabMarkdown(content: string, sourceLabel = ""): ParseVocabMarkdownResult {
  const warnings: string[] = [];
  const topicMap = new Map<string, ParsedVocabTopic>();
  let currentKey = normalizeTopicKey("Общее");
  let currentTitle = "Общее";

  const ensureTopic = (rawTitle: string) => {
    const title = canonicalTopicTitle(rawTitle);
    const key = normalizeTopicKey(title);
    let t = topicMap.get(key);
    if (!t) {
      t = { title: title.trim(), key, words: [] };
      topicMap.set(key, t);
    }
    currentKey = key;
    currentTitle = t.title;
    return t;
  };

  ensureTopic("Общее");

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("<!--")) continue;

    const hm = trimmed.match(HEADING_RE);
    if (hm) {
      ensureTopic(hm[2]!.trim());
      continue;
    }

    const word = parseWordLine(trimmed);
    if (!word) continue;
    const topic = topicMap.get(currentKey) ?? ensureTopic(currentTitle);
    topic.words.push({
      ...word,
      topic: topic.title,
      ...(sourceLabel ? {} : {}),
    });
  }

  const topics = [...topicMap.values()].filter((t) => t.words.length > 0);
  const totalWords = topics.reduce((n, t) => n + t.words.length, 0);

  if (totalWords === 0) {
    warnings.push(
      sourceLabel
        ? `${sourceLabel}: не найдено строк «армянский | транскрипция | перевод»`
        : "Не найдено строк слов (формат: բարև | barev | привет)",
    );
  }

  return { topics, totalWords, warnings };
}

/** Слияние тем из нескольких файлов (одинаковые ключи объединяются). */
export function mergeParsedTopics(all: ParsedVocabTopic[]): ParsedVocabTopic[] {
  const map = new Map<string, ParsedVocabTopic>();
  for (const t of all) {
    const prev = map.get(t.key);
    if (!prev) {
      map.set(t.key, { ...t, words: [...t.words] });
    } else {
      prev.words.push(...t.words);
    }
  }
  return [...map.values()].filter((t) => t.words.length > 0);
}

/** Поиск темы по вводу Картеля: точное совпадение, затем частичное. */
export function resolveTopicByUserInput(
  input: string,
  topics: ParsedVocabTopic[],
): ParsedVocabTopic | null {
  const q = normalizeTopicKey(input);
  if (!q) return null;

  const exact = topics.find((t) => t.key === q);
  if (exact) return exact;

  const partial = topics.filter((t) => t.key.includes(q) || q.includes(t.key));
  if (partial.length === 1) return partial[0]!;
  if (partial.length > 1) {
    const starts = partial.filter((t) => t.key.startsWith(q) || t.title.toLowerCase().startsWith(q));
    if (starts.length === 1) return starts[0]!;
    return null;
  }

  return null;
}

export function pickRandomWordsFromTopic(topic: ParsedVocabTopic, count: number): VocabWordEntry[] {
  const pool = topic.words.filter((w) => w.armenian_word.trim());
  if (pool.length <= count) return [...pool];
  const shuffled = [...pool].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count);
}
