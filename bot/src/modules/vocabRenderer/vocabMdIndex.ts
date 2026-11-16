import fs from "node:fs/promises";
import path from "node:path";
import {
  mergeParsedTopics,
  parseVocabMarkdown,
  pickRandomWordsFromTopic,
  resolveTopicByUserInput,
  type ParsedVocabTopic,
} from "./parseVocabMarkdown.js";
import type { VocabWordEntry } from "./vocabWord.js";
import { VOCAB_INDEX_PATH, VOCAB_SOURCES_DIR } from "../shared/paths.js";

export type VocabIndexFile = {
  rebuiltAt: string;
  sourceFiles: string[];
  topics: Array<{
    title: string;
    key: string;
    wordCount: number;
    words: VocabWordEntry[];
  }>;
};

let memoryTopics: ParsedVocabTopic[] | null = null;

async function ensureSourcesDir(): Promise<void> {
  await fs.mkdir(VOCAB_SOURCES_DIR, { recursive: true });
}

export async function listVocabSourceFilenames(): Promise<string[]> {
  await ensureSourcesDir();
  const names = await fs.readdir(VOCAB_SOURCES_DIR);
  return names.filter((n) => n.toLowerCase().endsWith(".md")).sort();
}

/** Пересобрать индекс из всех .md в data/vocab_sources/. */
export async function rebuildVocabIndex(): Promise<VocabIndexFile> {
  await ensureSourcesDir();
  const files = await listVocabSourceFilenames();
  const parsed: ParsedVocabTopic[] = [];

  for (const name of files) {
    const full = path.join(VOCAB_SOURCES_DIR, name);
    const content = await fs.readFile(full, "utf8");
    const { topics } = parseVocabMarkdown(content, name);
    for (const t of topics) {
      for (const w of t.words) {
        w.topic = t.title;
      }
    }
    parsed.push(...topics);
  }

  const merged = mergeParsedTopics(parsed);
  memoryTopics = merged;

  const index: VocabIndexFile = {
    rebuiltAt: new Date().toISOString(),
    sourceFiles: files,
    topics: merged.map((t) => ({
      title: t.title,
      key: t.key,
      wordCount: t.words.length,
      words: t.words,
    })),
  };

  await fs.writeFile(VOCAB_INDEX_PATH, JSON.stringify(index, null, 2), "utf8");
  console.log(
    `[vocabMdIndex] Индекс: ${files.length} файлов, ${merged.length} тем, ${index.topics.reduce((n, x) => n + x.wordCount, 0)} слов`,
  );
  return index;
}

async function loadTopicsFromDisk(): Promise<ParsedVocabTopic[]> {
  if (memoryTopics) return memoryTopics;
  try {
    const raw = await fs.readFile(VOCAB_INDEX_PATH, "utf8");
    const data = JSON.parse(raw) as VocabIndexFile;
    memoryTopics = data.topics.map((t) => ({
      title: t.title,
      key: t.key,
      words: t.words,
    }));
    return memoryTopics;
  } catch {
    const idx = await rebuildVocabIndex();
    memoryTopics = idx.topics.map((t) => ({
      title: t.title,
      key: t.key,
      words: t.words,
    }));
    return memoryTopics;
  }
}

export async function getVocabTopics(): Promise<ParsedVocabTopic[]> {
  return loadTopicsFromDisk();
}

export async function listTopicTitles(): Promise<string[]> {
  const topics = await getVocabTopics();
  return topics.map((t) => t.title).sort((a, b) => a.localeCompare(b, "ru"));
}

export async function saveUploadedVocabMd(
  originalName: string,
  content: string,
): Promise<{ filename: string; index: VocabIndexFile }> {
  await ensureSourcesDir();
  const safeBase = originalName.replace(/[^\w.\-()\u0400-\u04FF\u0530-\u058F ]+/gi, "_").slice(0, 120);
  const filename = `${Date.now()}_${safeBase.endsWith(".md") ? safeBase : `${safeBase}.md`}`;
  await fs.writeFile(path.join(VOCAB_SOURCES_DIR, filename), content, "utf8");
  const index = await rebuildVocabIndex();
  return { filename, index };
}

export async function pickRandomWordsForTheme(
  themeInput: string,
  count: number,
): Promise<
  | { ok: true; topic: ParsedVocabTopic; words: VocabWordEntry[] }
  | { ok: false; error: string; suggestions?: string[] }
> {
  const topics = await getVocabTopics();
  if (topics.length === 0) {
    return {
      ok: false,
      error:
        "Нет загруженных словарей. Нажмите «Карточка слов» → «Загрузить файл MD со словами» и пришлите .md (заголовки = темы, строки: армянский | транскрипция | перевод).",
    };
  }

  const topic = resolveTopicByUserInput(themeInput, topics);
  if (!topic) {
    const suggestions = topics.map((t) => t.title).slice(0, 25);
    return {
      ok: false,
      error: `Тема «${themeInput.trim()}» не найдена среди ${topics.length} тем.`,
      suggestions,
    };
  }

  if (topic.words.length < count) {
    return {
      ok: false,
      error: `В теме «${topic.title}» только ${topic.words.length} слов (нужно минимум ${count}).`,
    };
  }

  return { ok: true, topic, words: pickRandomWordsFromTopic(topic, count) };
}

/** Сброс кэша (для тестов). */
export function resetVocabIndexCache(): void {
  memoryTopics = null;
}
