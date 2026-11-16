/** Один элемент списка «10 слов недели». */
export type WeekWordEntry = {
  hy: string;
  tr: string;
  ru: string;
};

export function formatWeekWordsTelegram(entries: readonly WeekWordEntry[]): string {
  return entries
    .map((e, i) => `${i + 1}. ${e.hy.trim()} - ${e.tr.trim()} - ${e.ru.trim()}`.trim())
    .join("\n");
}

/** Текст для нейросети: только эта лексика. */
export function formatWeekWordsQuizMaterial(entries: readonly WeekWordEntry[]): string {
  const lines = formatWeekWordsTelegram(entries);
  return (
    "РЕЖИМ «ТОЛЬКО СПИСОК НЕДЕЛИ».\n\n" +
    "Ниже РОВНО 10 единиц. Все вопросы и все варианты ответов проверяют знание ТОЛЬКО этих слов, их переводов и транскрипций.\n" +
    "Нельзя использовать другую армянскую лексику вне списка. Нельзя добавлять новые армянские слова в викторину.\n\n" +
    "Формат строки: армянское слово или словосочетание - латинская транскрипция - русский перевод.\n\n" +
    lines
  );
}

export function parseWeekWordsListJson(raw: unknown): WeekWordEntry[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length !== 10) return null;
  const HY_RANGE = /[\u0530-\u058F]/;
  const out: WeekWordEntry[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return null;
    const o = item as Record<string, unknown>;
    const hy = typeof o.hy === "string" ? o.hy.trim() : "";
    const tr = typeof o.tr === "string" ? o.tr.trim() : "";
    const ru = typeof o.ru === "string" ? o.ru.trim() : "";
    if (!hy || !tr || !ru || !HY_RANGE.test(hy)) return null;
    if (hy.length > 120 || tr.length > 120 || ru.length > 160) return null;
    out.push({ hy, tr, ru });
  }
  return out.length === 10 ? out : null;
}
