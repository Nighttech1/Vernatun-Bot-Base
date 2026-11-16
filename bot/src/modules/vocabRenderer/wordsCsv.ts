import { readCsvFile, writeCsv } from "../shared/csvIO.js";
import { WORDS_CSV_PATH } from "../shared/paths.js";

export type WordRow = {
  id: string;
  armenian_word: string;
  transcription: string;
  russian_translation: string;
  is_learned: string;
};

const HEADERS = [
  "id",
  "armenian_word",
  "transcription",
  "russian_translation",
  "is_learned",
] as const;

export async function loadWords(): Promise<WordRow[]> {
  const { rows } = await readCsvFile(WORDS_CSV_PATH);
  return rows.map((r) => ({
    id: r.id ?? "",
    armenian_word: r.armenian_word ?? "",
    transcription: r.transcription ?? "",
    russian_translation: r.russian_translation ?? "",
    is_learned: r.is_learned ?? "0",
  }));
}

export async function pickUnlearnedWords(count: number): Promise<WordRow[]> {
  const all = await loadWords();
  const pool = all.filter((w) => w.is_learned !== "1" && w.armenian_word.trim());
  if (pool.length < count) return pool;
  const shuffled = [...pool].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count);
}

export async function markWordsLearned(ids: string[]): Promise<void> {
  const all = await loadWords();
  const idSet = new Set(ids);
  const updated = all.map((w) =>
    idSet.has(w.id) ? { ...w, is_learned: "1" } : w,
  );
  await writeCsv(
    WORDS_CSV_PATH,
    [...HEADERS],
    updated.map((w) => ({ ...w })),
  );
}
