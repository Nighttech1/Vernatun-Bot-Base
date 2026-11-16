import { randomBytes } from "node:crypto";
import type { AiEnvKeys } from "../llm/keys.js";
import { runChatCompletion } from "../llm/chatCompletion.js";
import {
  gameLlmDifficultySystemAppend,
  hangmanTemperature,
  hundredToOneTemperature,
  janQuizTemperature,
  type GameLlmDifficulty,
} from "./gameLlmDifficulty.js";

const DEFAULT_PROMPT_GENERATION =
  "Тематика: армянский быт, еда, традиции, Ереван, диаспора, культура. " +
  "Ответы для «100 к одному» должны быть короткими (1–4 слова), узнаваемыми для русскоязычной аудитории клуба.";

const DEFAULT_PROMPT_BEHAVIOR =
  "Стиль реплик короткий, с иронией; образ — уважаемый «казначей картеля», без оскорблений и политики.";

export function resolveGenerationPrompt(envGen: string | null): string {
  return (envGen && envGen.trim()) || DEFAULT_PROMPT_GENERATION;
}

export function resolveBehaviorPrompt(envBeh: string | null): string {
  return (envBeh && envBeh.trim()) || DEFAULT_PROMPT_BEHAVIOR;
}

const ANTI_REPEAT_HINT =
  "Каждый вызов — новая уникальная задача: не повторяй дословно типовые вопросы и наборы ответов; меняй угол темы.";

function userSeedLine(kind: string): string {
  const nonce = randomBytes(5).toString("hex");
  return `${kind} (случайный id запроса: ${nonce}).`;
}

function parseJsonObject(raw: string): unknown {
  const t = raw.trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("В ответе модели нет JSON-объекта");
  }
  return JSON.parse(t.slice(start, end + 1)) as unknown;
}

export type HundredPack = { question: string; answers: string[] };

export async function llmGenerateHundredToOne(
  keys: AiEnvKeys,
  generationAppend: string | null,
  behaviorAppend: string | null,
  difficulty: GameLlmDifficulty,
): Promise<{ ok: true; pack: HundredPack } | { ok: false; error: string }> {
  const gen = resolveGenerationPrompt(
    generationAppend?.trim()
      ? `${DEFAULT_PROMPT_GENERATION}\n\nДополнительно: ${generationAppend.trim()}`
      : null,
  );
  const beh = resolveBehaviorPrompt(
    behaviorAppend?.trim()
      ? `${DEFAULT_PROMPT_BEHAVIOR}\n\nДополнительно: ${behaviorAppend.trim()}`
      : null,
  );

  const system =
    `${beh}\n\nТы генератор данных для игры «100 к одному». Ответь строго одним JSON-объектом без markdown:\n` +
    `{"question":"текст вопроса","answers":["самый популярный ответ","2","3","4","5"]}\n` +
    `Ровно 5 строк в answers, от более к менее популярному. Язык вопроса и ответов — русский.\n` +
    `Контекст генерации: ${gen}\n\n${gameLlmDifficultySystemAppend(difficulty)}\n${ANTI_REPEAT_HINT}`;

  const r = await runChatCompletion(keys, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: userSeedLine("Сгенерируй новый раунд «100 к 1»") },
    ],
    max_tokens: 500,
    temperature: hundredToOneTemperature(difficulty),
  });

  if (!r.ok) return { ok: false, error: r.error };

  try {
    const data = parseJsonObject(r.content) as { question?: unknown; answers?: unknown };
    const question = typeof data.question === "string" ? data.question.trim() : "";
    const ans = Array.isArray(data.answers) ? data.answers : [];
    const answers = ans
      .map((x) => (typeof x === "string" ? x.trim() : ""))
      .filter((x) => x.length > 0)
      .slice(0, 5);
    if (!question || answers.length !== 5) {
      return { ok: false, error: "Модель вернула неполный JSON (нужны question и 5 answers)" };
    }
    return { ok: true, pack: { question, answers } };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  }
}

export async function llmGenerateHangmanWord(
  keys: AiEnvKeys,
  generationAppend: string | null,
  behaviorAppend: string | null,
  difficulty: GameLlmDifficulty,
): Promise<{ ok: true; word: string; hint: string } | { ok: false; error: string }> {
  const gen = resolveGenerationPrompt(
    generationAppend?.trim()
      ? `${DEFAULT_PROMPT_GENERATION}\n\nДополнительно: ${generationAppend.trim()}`
      : null,
  );
  const beh = resolveBehaviorPrompt(
    behaviorAppend?.trim()
      ? `${DEFAULT_PROMPT_BEHAVIOR}\n\nДополнительно: ${behaviorAppend.trim()}`
      : null,
  );

  const system =
    `${beh}\n\nJSON без markdown: {"word":"слово кириллицей 5-12 букв без пробелов","hint":"короткая подсказка"}\n` +
    `Слово — существительное в именительном падеже (еда, место, традиция, связанное с Арменией или клубом). Контекст: ${gen}\n\n` +
    `${gameLlmDifficultySystemAppend(difficulty)}\n${ANTI_REPEAT_HINT}`;

  const r = await runChatCompletion(keys, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: userSeedLine("Загадай одно новое слово для виселицы") },
    ],
    max_tokens: 120,
    temperature: hangmanTemperature(difficulty),
  });

  if (!r.ok) return { ok: false, error: r.error };

  try {
    const data = parseJsonObject(r.content) as { word?: unknown; hint?: unknown };
    let word = typeof data.word === "string" ? data.word.trim().toLowerCase() : "";
    const hint = typeof data.hint === "string" ? data.hint.trim() : "Угадай слово.";
    word = word.replace(/ё/g, "е").replace(/[^а-я]/gi, "");
    if (word.length < 4 || word.length > 14) {
      return { ok: false, error: `Некорректная длина слова от модели: ${word.length}` };
    }
    return { ok: true, word, hint };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  }
}

export type JanQuizPack = { question: string; options: string[]; correctIndex: number };

export async function llmGenerateJanQuiz(
  keys: AiEnvKeys,
  generationAppend: string | null,
  behaviorAppend: string | null,
  difficulty: GameLlmDifficulty,
): Promise<{ ok: true; pack: JanQuizPack } | { ok: false; error: string }> {
  const gen = resolveGenerationPrompt(
    generationAppend?.trim()
      ? `${DEFAULT_PROMPT_GENERATION}\n\nДополнительно: ${generationAppend.trim()}`
      : null,
  );
  const beh = resolveBehaviorPrompt(
    behaviorAppend?.trim()
      ? `${DEFAULT_PROMPT_BEHAVIOR}\n\nДополнительно: ${behaviorAppend.trim()}`
      : null,
  );

  const system =
    `${beh}\n\nJSON без markdown: {"question":"...","options":["A","B","C","D"],"correctIndex":0}\n` +
    `correctIndex — 0..3, один верный вариант. Вопрос по теме клуба / Армении. Контекст: ${gen}\n\n` +
    `${gameLlmDifficultySystemAppend(difficulty)}\n${ANTI_REPEAT_HINT}`;

  const r = await runChatCompletion(keys, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: userSeedLine("Сгенерируй один новый вопрос викторины с 4 вариантами") },
    ],
    max_tokens: 400,
    temperature: janQuizTemperature(difficulty),
  });

  if (!r.ok) return { ok: false, error: r.error };

  try {
    const data = parseJsonObject(r.content) as {
      question?: unknown;
      options?: unknown;
      correctIndex?: unknown;
    };
    const question = typeof data.question === "string" ? data.question.trim() : "";
    const opts = Array.isArray(data.options) ? data.options : [];
    const options = opts
      .map((x) => (typeof x === "string" ? x.trim() : ""))
      .filter((x) => x.length > 0)
      .slice(0, 4);
    const ci = typeof data.correctIndex === "number" ? data.correctIndex : Number.NaN;
    if (!question || options.length !== 4 || !Number.isInteger(ci) || ci < 0 || ci > 3) {
      return { ok: false, error: "Модель вернула неполный JSON для викторины" };
    }
    return { ok: true, pack: { question, options, correctIndex: ci } };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  }
}
