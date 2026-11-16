import type { WeekWordEntry } from "../../content/weekWordsTypes.js";

/** Одна строка словаря для карточки (из markdown, ИИ или legacy CSV). */
export type VocabWordEntry = {
  armenian_word: string;
  transcription: string;
  russian_translation: string;
  /** Только для legacy words.csv */
  id?: string;
  topic?: string;
};

export function weekWordsToVocabEntries(entries: readonly WeekWordEntry[]): VocabWordEntry[] {
  return entries.map((e) => ({
    armenian_word: e.hy,
    transcription: e.tr,
    russian_translation: e.ru,
  }));
}

/** Первая карточка: слова 1–5; вторая: 6–10. */
export function splitVocabWordsForTwoCards(words: readonly VocabWordEntry[]): {
  first: VocabWordEntry[];
  second: VocabWordEntry[];
} {
  if (words.length !== 10) {
    throw new Error(`Ожидалось ровно 10 слов для двух карточек, получено ${words.length}.`);
  }
  return {
    first: words.slice(0, 5) as VocabWordEntry[],
    second: words.slice(5, 10) as VocabWordEntry[],
  };
}
