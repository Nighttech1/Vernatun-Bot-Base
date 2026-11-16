import type { AiEnvKeys } from "../llm/keys.js";
import { runChatCompletion } from "../llm/chatCompletion.js";

export type GeneratedQuiz = {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
};

/** Режим ИИ-викторин по учебному материалу (см. /quiz 1|2|3). */
export type QuizGenerationFormat = 1 | 2 | 3;

export function normalizeQuizFormat(n: number | null | undefined): QuizGenerationFormat {
  if (n === 2) return 2;
  if (n === 3) return 3;
  return 1;
}

const SYSTEM_SINGLE = `Ты помощник модератора закрытого клуба «Вернатун» (армянский язык, культура, диаспора).
По переданному материалу (фрагмент учебника, список слов/выражений на армянском с переводом и т.п.) придумай ОДНУ викторину для чата Telegram.

Требования:
- Вопрос по сути материала: перевод, правописание, окончание по правилу, выбор правильной формы и т.д.
- Ровно 4 варианта ответа, один верный.
- Каждый вариант обязан содержать хотя бы одно армянское слово или короткую армянскую фразу по теме материала. Запрещены варианты без букв армянского алфавита (Unicode Armenian). Порядок строго: сначала армянский текст, сразу без пробела круглые скобки с русским переводом внутри — ես եմ (я есть), մահճակալ (кровать). Неправильно: я есть (ես եմ) — сначала русский; нужно наоборот: ես եմ (я есть). Перевод в скобках — из материала или по смыслу. Укладывайся в длину варианта.
- Формулировки дружелюбные, без политики и оскорблений.
- Ответь ТОЛЬКО валидным JSON без пояснений и без markdown-обёртки:
{"question":"...","options":["","","",""],"correct_index":0,"explanation":"короткая справка почему верный ответ верный"}

Поля:
- question: до 250 символов
- options: массив из 4 непустых строк, каждая до 100 символов
- correct_index: целое 0..3
- explanation: до 320 символов (внутреннее поле JSON; в Telegram не показывается)`;

const SYSTEM_SINGLE_MODE2 = `Ты помощник модератора закрытого клуба «Вернатун» (армянский язык, культура, диаспора).
По переданному материалу (списки слов с переводом и т.п.) придумай ОДНУ викторину для чата Telegram.

Формат викторины (строго):
- В поле question — ОДНО армянское слово или очень короткое словосочетание ТОЛЬКО армянскими буквами (из материала или по смыслу). Без перевода в тексте вопроса.
- В options — ровно 4 строки. Каждый вариант: сначала армянское слово или короткая фраза (как возможный «ответ» на вопрос из слова в question), сразу без пробела круглые скобки с русским переводом внутри — ներքնակ (матрас), դու ես (ты есть). Запрещены варианты только кириллицей без армянских букв; запрещён порядок «русский (армянский)». Один вариант — верный перевод слова из question по материалу, три — правдоподобные армянские ошибки с верными по смыслу русскими подписями в скобках.
- Ответь ТОЛЬКО валидным JSON без пояснений и без markdown-обёртки:
{"question":"...","options":["","","",""],"correct_index":0,"explanation":"коротко почему верный ответ верный"}

Поля:
- question: до 120 символов (только армянский в вопросе)
- options: 4 непустые строки, до 100 символов каждая (армянский, затем (русский))
- correct_index: 0..3
- explanation: до 320 символов`;

const SYSTEM_SINGLE_MODE3 = `Ты помощник модератора закрытого клуба «Вернатун» (армянский язык, культура, диаспора).
По переданному материалу придумай ОДНУ викторину для чата Telegram.

Формат викторины (строго):
- В поле question укажи ОДНО русское слово или очень короткую русскую фразу (смысл из материала). Без армянского в тексте вопроса.
- В options — ровно 4 строки: все варианты на АРМЯНСКОМ (армянский алфавит). Один — верный перевод, три — правдоподобные ошибки.
- Ответь ТОЛЬКО валидным JSON без пояснений и без markdown-обёртки:
{"question":"...","options":["","","",""],"correct_index":0,"explanation":"коротко почему верный ответ верный"}

Поля:
- question: до 120 символов (только русский в вопросе)
- options: 4 непустые строки на армянском, до 100 символов
- correct_index: 0..3
- explanation: до 320 символов`;

function systemBatch(count: number): string {
  return `Ты помощник модератора закрытого клуба «Вернатун» (армянский язык, культура, диаспора).
По переданному материалу придумай РОВНО ${count} РАЗНЫХ викторин для чата Telegram (разные углы: перевод, грамматика, правописание, лексика и т.д.).

Требования:
- У каждой викторины ровно 4 варианта, один верный.
- Каждый вариант обязан содержать армянский фрагмент. Запрещены варианты без армянских букв. Порядок: армянский текст, сразу (русский перевод в скобках), как ես եմ (я есть). Не ставь русский снаружи, армянский внутри скобок. До 100 символов на вариант.
- Без политики и оскорблений.
- Ответь ТОЛЬКО валидным JSON без markdown-обёртки:
{"quizzes":[{"question":"...","options":["","","",""],"correct_index":0,"explanation":"..."}, ... ]}

Массив "quizzes" должен содержать ровно ${count} объектов.
Поля каждого элемента:
- question: до 250 символов
- options: 4 непустые строки, до 100 символов каждая
- correct_index: 0..3
- explanation: до 320 символов (внутреннее поле JSON; в Telegram не показывается)`;
}

function systemBatchMode2(count: number): string {
  return `Ты помощник модератора закрытого клуба «Вернатун» (армянский язык, культура, диаспора).
По материалу придумай РОВНО ${count} РАЗНЫХ викторин.

У каждой викторины:
- question: одно армянское слово или короткое выражение ТОЛЬКО армянскими буквами (до 120 символов).
- options: 4 варианта. В каждом: армянский текст (возможный ответ к слову из question), сразу (русский перевод в скобках), формат ներքնակ (матрас). Без вариантов только на русском. Один вариант верный по материалу.
- Без политики и оскорблений.

JSON без markdown:
{"quizzes":[{"question":"...","options":["","","",""],"correct_index":0,"explanation":"..."}, ... ]}
Ровно ${count} элементов в quizzes.`;
}

function systemBatchMode3(count: number): string {
  return `Ты помощник модератора закрытого клуба «Вернатун» (армянский язык, культура, диаспора).
По материалу придумай РОВНО ${count} РАЗНЫХ викторин.

У каждой викторины:
- question: одно русское слово или короткая фраза (до 120 символов), без армянского в вопросе.
- options: 4 варианта на АРМЯНСКОМ (армянский алфавит); один верный перевод.
- Без политики и оскорблений.

JSON без markdown:
{"quizzes":[{"question":"...","options":["","","",""],"correct_index":0,"explanation":"..."}, ... ]}
Ровно ${count} элементов в quizzes.`;
}

function systemSingleForMode(mode: QuizGenerationFormat): string {
  if (mode === 2) return SYSTEM_SINGLE_MODE2;
  if (mode === 3) return SYSTEM_SINGLE_MODE3;
  return SYSTEM_SINGLE;
}

function systemBatchForMode(mode: QuizGenerationFormat, count: number): string {
  if (mode === 2) return systemBatchMode2(count);
  if (mode === 3) return systemBatchMode3(count);
  return systemBatch(count);
}

function withAdminAppend(base: string, promptAppend: string | null | undefined): string {
  const a = promptAppend?.trim();
  if (!a) return base;
  return `${base}\n\nДополнительные указания администратора (обязательно учти при составлении викторин):\n${a}`;
}

/** Только переданная лексика (10 слов недели), без остального урока. */
export type QuizLexiconScope = "lesson" | "week_words";

function withWeekWordsScope(base: string): string {
  return (
    base +
    `\n\nКРИТИЧЕСКИ ДЛЯ ЭТОГО ЗАПРОСА (режим «только слова недели»): вопрос и все четыре варианта опираются **только** на 10 армянских единиц из списка и их русские переводы. Новую армянскую лексику не вводить. Остальной учебный текст игнорируй.`
  );
}

function userBodyLesson(trimmed: string): string {
  return (
    "Материал для викторин (может быть длинным):\n\n" +
    trimmed.slice(0, 14_000) +
    (trimmed.length > 14_000 ? "\n\n[…обрезано…]" : "")
  );
}

function extractJsonObject(text: string): string | null {
  const t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)```$/im.exec(t);
  const body = fence ? fence[1]!.trim() : t;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  return body.slice(start, end + 1);
}

function clamp(s: string, max: number): string {
  const x = s.trim();
  if (x.length <= max) return x;
  return `${x.slice(0, max - 1)}…`;
}

function parseOneQuizObject(o: unknown): GeneratedQuiz | null {
  if (typeof o !== "object" || o === null) return null;
  const rec = o as Record<string, unknown>;
  const question = typeof rec.question === "string" ? rec.question : "";
  const optionsRaw = rec.options;
  const correctIndex = typeof rec.correct_index === "number" ? rec.correct_index : -1;
  const explanation = typeof rec.explanation === "string" ? rec.explanation : "";

  if (!Array.isArray(optionsRaw) || optionsRaw.length !== 4) return null;

  const options: string[] = [];
  for (const x of optionsRaw) {
    if (typeof x !== "string" || !x.trim()) return null;
    options.push(clamp(x, 100));
  }

  if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) return null;

  const q = clamp(question, 250);
  if (!q) return null;

  const expl = clamp(explanation, 320);

  return {
    question: q,
    options,
    correctIndex,
    explanation: expl || "Верный ответ следует из материала.",
  };
}

export type GenerateQuizResult =
  | { ok: true; quiz: GeneratedQuiz }
  | { ok: false; error: string };

export type GenerateQuizBatchResult =
  | { ok: true; quizzes: GeneratedQuiz[] }
  | { ok: false; error: string };

const MAX_BATCH = 15;

export async function generateQuizBatchFromMaterial(
  keys: AiEnvKeys,
  material: string,
  count: number,
  promptAppend?: string | null,
  format: QuizGenerationFormat = 1,
  lexiconScope: QuizLexiconScope = "lesson",
): Promise<GenerateQuizBatchResult> {
  const n = Math.min(MAX_BATCH, Math.max(1, Math.floor(count)));
  const trimmed = material.trim();
  const minLen = lexiconScope === "week_words" ? 80 : 20;
  if (trimmed.length < minLen) {
    return {
      ok: false,
      error:
        lexiconScope === "week_words"
          ? "Список слов недели не найден или слишком короткий — выполните /week_words после учебного текста."
          : "Слишком мало текста — добавьте хотя бы абзац или список слов.",
    };
  }

  const userBody = lexiconScope === "week_words" ? trimmed : userBodyLesson(trimmed);

  const systemCoreRaw = n === 1 ? systemSingleForMode(format) : systemBatchForMode(format, n);
  const systemCore = lexiconScope === "week_words" ? withWeekWordsScope(systemCoreRaw) : systemCoreRaw;

  const r = await runChatCompletion(keys, {
    messages: [
      { role: "system", content: withAdminAppend(systemCore, promptAppend) },
      { role: "user", content: userBody },
    ],
    max_tokens: n === 1 ? 900 : Math.min(4000, 400 + n * 350),
    temperature: n === 1 ? 0.35 : 0.45,
  });

  if (!r.ok) {
    return { ok: false, error: r.error };
  }

  const jsonStr = extractJsonObject(r.content);
  if (!jsonStr) {
    return { ok: false, error: "Модель вернула не JSON — попробуйте ещё раз или упростите материал." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr) as unknown;
  } catch {
    return { ok: false, error: "Не удалось разобрать JSON от модели." };
  }

  if (n === 1) {
    const one = parseOneQuizObject(parsed);
    if (!one) {
      return { ok: false, error: "Неверная структура одной викторины." };
    }
    return { ok: true, quizzes: [one] };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return { ok: false, error: "Неверная структура ответа." };
  }
  const root = parsed as Record<string, unknown>;
  const arr = root.quizzes;
  if (!Array.isArray(arr)) {
    return { ok: false, error: "В JSON нужен массив quizzes." };
  }
  if (arr.length !== n) {
    return {
      ok: false,
      error: `Модель вернула ${arr.length} викторин вместо ${n}. Попробуйте ещё раз или уменьшите число.`,
    };
  }

  const out: GeneratedQuiz[] = [];
  for (const item of arr) {
    const q = parseOneQuizObject(item);
    if (!q) {
      return { ok: false, error: "Один из элементов quizzes битый (поля/варианты)." };
    }
    out.push(q);
  }

  return { ok: true, quizzes: out };
}

export async function generateQuizFromMaterial(
  keys: AiEnvKeys,
  material: string,
  promptAppend?: string | null,
  format: QuizGenerationFormat = 1,
  lexiconScope: QuizLexiconScope = "lesson",
): Promise<GenerateQuizResult> {
  const batch = await generateQuizBatchFromMaterial(keys, material, 1, promptAppend, format, lexiconScope);
  if (!batch.ok) {
    return { ok: false, error: batch.error };
  }
  const quiz = batch.quizzes[0];
  if (!quiz) {
    return { ok: false, error: "Пустой результат." };
  }
  return { ok: true, quiz };
}
