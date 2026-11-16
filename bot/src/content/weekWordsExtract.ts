import type { AiEnvKeys } from "../llm/keys.js";
import { runChatCompletion } from "../llm/chatCompletion.js";
import type { WeekWordEntry } from "./weekWordsTypes.js";
import { parseWeekWordsListJson } from "./weekWordsTypes.js";

const SYSTEM = `Ты помощник клуба «Вернатун» (армянский язык).
Из присланного учебного материала выбери РОВНО **10 разных** слов или очень коротких словосочетаний — самые полезные для запоминания на неделю.

Ответь ТОЛЬКО JSON без markdown:
{"entries":[{"hy":"...","tr":"...","ru":"..."}, ... ровно 10 элементов]}

Поля каждого элемента:
- hy — только армянский алфавит Unicode (можно несколько слов через пробел, коротко)
- tr — **латинская транскрипция** произношения (армянская романизация), без армянских букв
- ru — русский перевод или пояснение (кириллица)

Требования:
- ровно 10 элементов;
- без дубликатов по смыслу;
- hy содержит хотя бы одну армянскую букву;
- tr и ru не пустые;
- без политики и оскорблений.`;

function extractJsonObject(text: string): string | null {
  const t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)```$/im.exec(t);
  const body = fence ? fence[1]!.trim() : t;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  return body.slice(start, end + 1);
}

export type ExtractWeekWordsResult = { ok: true; entries: WeekWordEntry[] } | { ok: false; error: string };

export async function extractTenWeekWordsFromMaterial(
  keys: AiEnvKeys,
  material: string,
): Promise<ExtractWeekWordsResult> {
  const trimmed = material.trim();
  if (trimmed.length < 20) {
    return {
      ok: false,
      error:
        "Материала мало или он пустой. Сначала сохраните учебный текст: /lesson_material или /quiz content — затем снова /week_words.",
    };
  }

  const r = await runChatCompletion(keys, {
    messages: [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content:
          "Материал урока:\n\n" +
          trimmed.slice(0, 14_000) +
          (trimmed.length > 14_000 ? "\n\n[…]" : ""),
      },
    ],
    max_tokens: 1200,
    temperature: 0.35,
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
    return { ok: false, error: "Не удалось разобрать JSON." };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return { ok: false, error: "Неверная структура JSON." };
  }
  const entries = parseWeekWordsListJson((parsed as Record<string, unknown>).entries);
  if (!entries) {
    return {
      ok: false,
      error: "В ответе модели нужен массив entries из ровно 10 объектов hy/tr/ru.",
    };
  }

  return { ok: true, entries };
}
