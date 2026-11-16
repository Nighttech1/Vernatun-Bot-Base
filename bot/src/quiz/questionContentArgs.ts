/** Ведущая цифра 1|2|3 в хвосте команды /quiz — режим генерации (сохраняется в БД). */
export function stripLeadingQuizMode(raw: string): { mode: 1 | 2 | 3 | null; rest: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { mode: null, rest: "" };
  const parts = trimmed.split(/\s+/).filter(Boolean);
  const first = parts[0] ?? "";
  if (first === "1" || first === "2" || first === "3") {
    return {
      mode: parseInt(first, 10) as 1 | 2 | 3,
      rest: parts.slice(1).join(" ").trim(),
    };
  }
  return { mode: null, rest: trimmed };
}

export type ParsedQuizCommandTail = {
  useWeekWords: boolean;
  mode: 1 | 2 | 3 | null;
  restAfterMode: string;
  batchCountOverride: number | null;
  batchIntervalOverride: number | null;
};

/**
 * Хвост /quiz или /question: суффикс **words**, режим 1|2|3, опционально «N M» (число викторин и минут).
 * Если хвост — ровно две цифры «N M», это не режим генерации (избегаем путаницы /quiz 3 1 как режим 3).
 */
export function parseQuizCommandTail(raw: string): ParsedQuizCommandTail {
  let s = raw.trim();
  let useWeekWords = false;
  if (/\swords$/i.test(s)) {
    useWeekWords = true;
    s = s.replace(/\swords$/i, "").trim();
  } else if (/^words$/i.test(s)) {
    useWeekWords = true;
    s = "";
  }

  const tokens = s.split(/\s+/).filter(Boolean);
  if (tokens.length === 2 && /^\d+$/.test(tokens[0]!) && /^\d+$/.test(tokens[1]!)) {
    return {
      useWeekWords,
      mode: null,
      restAfterMode: "",
      batchCountOverride: Math.min(15, Math.max(1, parseInt(tokens[0]!, 10))),
      batchIntervalOverride: Math.min(1440, Math.max(0, parseInt(tokens[1]!, 10))),
    };
  }

  const sm = stripLeadingQuizMode(s);
  let restAfterMode = sm.rest.trim();
  let batchCountOverride: number | null = null;
  let batchIntervalOverride: number | null = null;
  const onlyNums = restAfterMode.match(/^(\d+)\s+(\d+)$/);
  if (onlyNums) {
    batchCountOverride = Math.min(15, Math.max(1, parseInt(onlyNums[1]!, 10)));
    batchIntervalOverride = Math.min(1440, Math.max(0, parseInt(onlyNums[2]!, 10)));
    restAfterMode = "";
  }

  return {
    useWeekWords,
    mode: sm.mode,
    restAfterMode,
    batchCountOverride,
    batchIntervalOverride,
  };
}

/** Хвост команды после /name или /name@Bot (без самого имени команды). */
export function commandTailFromMessageText(text: string, commandName: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return "";
  const withoutSlash = trimmed.slice(1);
  const parts = withoutSlash.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  const first = parts[0] ?? "";
  const base = first.split("@")[0]?.toLowerCase() ?? "";
  if (base !== commandName.toLowerCase()) return "";
  return parts.slice(1).join(" ").trim();
}

/** После слова content в хвосте команды есть числа N [M] (задать параметры серии). */
export function hasQuizContentNumericBatchArgs(rest: string): boolean {
  const parts = rest.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return false;
  if (parts[0]?.toLowerCase() !== "content") return false;
  return /^\d+$/.test(parts[1] ?? "");
}

/** /quiz content [N] [M] — строка вида "content" или "content 3 10". */
export function parseQuestionContentPayload(raw: string): { count: number; intervalMin: number } {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0 || parts[0]?.toLowerCase() !== "content") {
    return { count: 1, intervalMin: 0 };
  }
  let count = 1;
  let intervalMin = 0;
  if (parts[1] && /^\d+$/.test(parts[1])) {
    count = Math.min(15, Math.max(1, parseInt(parts[1], 10)));
  }
  if (parts[2] && /^\d+$/.test(parts[2])) {
    intervalMin = Math.min(1440, Math.max(0, parseInt(parts[2], 10)));
  }
  return { count, intervalMin };
}

/** /quiz_content [N] [M] — только числа в строке аргументов. */
export function parseQuestionContentAltPayload(raw: string): { count: number; intervalMin: number } {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  let count = 1;
  let intervalMin = 0;
  if (parts[0] && /^\d+$/.test(parts[0])) {
    count = Math.min(15, Math.max(1, parseInt(parts[0], 10)));
  }
  if (parts[1] && /^\d+$/.test(parts[1])) {
    intervalMin = Math.min(1440, Math.max(0, parseInt(parts[1], 10)));
  }
  return { count, intervalMin };
}

/** Для /question_1 words: суффикс words в конце хвоста команды. */
export function commandTailEndsWithWords(text: string, commandName: string): boolean {
  const tail = commandTailFromMessageText(text, commandName).trim();
  if (!tail) return false;
  return /^words$/i.test(tail) || /\swords$/i.test(tail);
}
