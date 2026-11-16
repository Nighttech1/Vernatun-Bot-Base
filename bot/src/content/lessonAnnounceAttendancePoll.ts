import type { Telegram } from "telegraf";

/** Если в БД/сессии нет опроса (старые данные или сбой парсинга). */
export const FALLBACK_ATTENDANCE_POLL_QUESTION =
  "Ну что, мы вас ждём? Отметьтесь — так проще понять, кто придёт 🎉";

/** Два смысла: буду на встрече / не буду (запас, если нет данных от ИИ). */
export const FALLBACK_ATTENDANCE_POLL_OPTIONS = [
  "Буду на встрече ✓",
  "В этот раз не смогу — пропускаю",
] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Подготовить вопрос и варианты к лимитам Telegram; при некорректных данных — запасной опрос.
 */
export function normalizePollForTelegram(
  question: string | null | undefined,
  options: string[] | null | undefined,
): { question: string; options: string[] } {
  const q = (question ?? "").trim().slice(0, 300);
  let opts = (options ?? []).map((x) => x.trim().slice(0, 100)).filter(Boolean);
  if (opts.length >= 2) {
    opts = [opts[0]!, opts[1]!];
  }
  if (!q || opts.length < 2) {
    return { question: FALLBACK_ATTENDANCE_POLL_QUESTION, options: [...FALLBACK_ATTENDANCE_POLL_OPTIONS] };
  }
  return { question: q, options: opts };
}

/**
 * Опрос после поста-анонса и в префлайте (текст от ИИ или запасной вариант).
 */
export async function sendLessonAnnounceAttendancePoll(
  telegram: Telegram,
  chatId: number | string,
  question: string,
  options: readonly string[],
  /** Для форум-групп: message_thread_id из .env (MAIN_GAME_THREAD_ID и т.д.). */
  threadOpts?: { message_thread_id?: number },
): Promise<Awaited<ReturnType<Telegram["sendPoll"]>>> {
  const { question: q, options: opts } = normalizePollForTelegram(question, [...options]);
  const msg = await telegram.sendPoll(chatId, q, opts, {
    is_anonymous: false,
    allows_multiple_answers: false,
    ...(threadOpts ?? {}),
  });
  await sleep(40);
  return msg;
}
