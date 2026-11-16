import path from "node:path";
import { promises as fs } from "node:fs";

export type WordPair = {
  hy: string;
  ru: string;
};

export type QuestionPayload = {
  prompt: string;
  answers: string[];
};

const MEMORY_DIR = path.resolve(process.cwd(), "memory");
const FACTS_FILE = path.join(MEMORY_DIR, "knowledge-facts.md");
const WORDS_FILE = path.join(MEMORY_DIR, "knowledge-words.md");
const LESSON_HISTORY_FILE = path.join(MEMORY_DIR, "lesson-words-history.md");

function normalizeForCompare(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[«»"'`.,!?;:()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitAnswers(raw: string): string[] {
  return raw
    .split(/[/;,]/)
    .map((part) => normalizeForCompare(part))
    .filter(Boolean);
}

function markdownSafe(input: string): string {
  return input.replace(/\r/g, "").trim();
}

export async function ensureKnowledgeFiles(): Promise<void> {
  await fs.mkdir(MEMORY_DIR, { recursive: true });
  await ensureFile(
    FACTS_FILE,
    "# Knowledge Facts\n\nДобавляйте факты и справки. Одна строка = один факт.\n\n",
  );
  await ensureFile(
    WORDS_FILE,
    "# Knowledge Words\n\nФормат строки: армянский — русский\nПример: բարեւ — привет\n\n",
  );
  await ensureFile(
    LESSON_HISTORY_FILE,
    "# Lesson Words History\n\nАрхив слов из предыдущих версий учебного материала.\n\n",
  );
}

async function ensureFile(filePath: string, initial: string): Promise<void> {
  try {
    await fs.access(filePath);
  } catch {
    await fs.writeFile(filePath, initial, "utf8");
  }
}

export function parseWordsMarkdown(content: string): WordPair[] {
  const lines = content.split(/\r?\n/);
  const pairs: WordPair[] = [];
  for (const raw of lines) {
    const line = raw.trim().replace(/^[-*]\s*/, "");
    if (!line || line.startsWith("#")) continue;
    const sep = line.match(/\s(?:—|–|-|:|\|)\s/);
    if (!sep || sep.index == null) continue;
    const left = line.slice(0, sep.index).trim();
    const right = line.slice(sep.index + sep[0].length).trim();
    if (!left || !right) continue;
    pairs.push({ hy: left, ru: right });
  }
  return pairs;
}

export function parseFactsMarkdown(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^[-*]\s*/, ""))
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

export async function readKnowledgeWords(): Promise<WordPair[]> {
  await ensureKnowledgeFiles();
  const raw = await fs.readFile(WORDS_FILE, "utf8");
  return parseWordsMarkdown(raw);
}

export async function readKnowledgeFacts(): Promise<string[]> {
  await ensureKnowledgeFiles();
  const raw = await fs.readFile(FACTS_FILE, "utf8");
  return parseFactsMarkdown(raw);
}

export async function appendKnowledgeFacts(text: string): Promise<number> {
  await ensureKnowledgeFiles();
  const cleaned = markdownSafe(text);
  if (!cleaned) return 0;
  await fs.appendFile(FACTS_FILE, `\n${cleaned}\n`, "utf8");
  return cleaned.length;
}

export async function appendKnowledgeWords(text: string): Promise<number> {
  await ensureKnowledgeFiles();
  const cleaned = markdownSafe(text);
  if (!cleaned) return 0;
  await fs.appendFile(WORDS_FILE, `\n${cleaned}\n`, "utf8");
  return cleaned.length;
}

export function extractWordPairsFromLessonMaterial(material: string): WordPair[] {
  return parseWordsMarkdown(material);
}

export async function appendLessonWordsHistory(previousMaterial: string, title: string): Promise<number> {
  await ensureKnowledgeFiles();
  const pairs = extractWordPairsFromLessonMaterial(previousMaterial);
  if (pairs.length === 0) return 0;
  const now = new Date().toISOString();
  const block =
    `\n## ${title}\n` +
    `- timestamp: ${now}\n` +
    `- pairs: ${pairs.length}\n\n` +
    pairs.map((pair) => `- ${pair.hy} — ${pair.ru}`).join("\n") +
    "\n";
  await fs.appendFile(LESSON_HISTORY_FILE, block, "utf8");
  return pairs.length;
}

export function buildQuestion1Payload(pair: WordPair): QuestionPayload {
  return {
    prompt: `question 1\nПереведите с армянского:\n${pair.hy}`,
    answers: splitAnswers(pair.ru),
  };
}

export function buildQuestion2Payload(pair: WordPair): QuestionPayload {
  return {
    prompt: `question 2\nПереведите с русского:\n${pair.ru}`,
    answers: splitAnswers(pair.hy),
  };
}

export function buildQuestion3Payload(fact: string): QuestionPayload {
  const split = fact.match(/\s(?:—|–|-|:|\|)\s/);
  if (split && split.index != null) {
    const left = fact.slice(0, split.index).trim();
    const right = fact.slice(split.index + split[0].length).trim();
    if (left && right) {
      return {
        prompt: `question 3\nВопрос по факту:\n${left}\n\nНапишите короткий ответ.`,
        answers: splitAnswers(right),
      };
    }
  }
  return {
    prompt: "question 3\nВопрос по факту",
    answers: [],
  };
}

export function isCorrectKnowledgeAnswer(answer: string, expectedAnswers: readonly string[]): boolean {
  const normalized = normalizeForCompare(answer);
  if (!normalized) return false;
  return expectedAnswers.some((item) => item === normalized);
}
