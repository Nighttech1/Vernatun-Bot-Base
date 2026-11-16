/**
 * Для «100» и виселицы: засчитываем только сообщение из одного слова.
 * Убираем невидимые символы и все виды юникод-пробелов — иначе клиенты могут
 * «склеить» несколько слов в один токен для простого split(/\s+/).
 */
export function normalizeGameMessageTextForWordCount(text: string): string {
  return text
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\p{Zs}+/gu, " ")
    .trim();
}

export function isSingleWordGameMessage(text: string): boolean {
  const t = normalizeGameMessageTextForWordCount(text);
  if (!t) return false;
  return t.split(/\s+/u).length === 1;
}
