import type { Telegram } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import type { GeneratedQuiz } from "./generateContentQuiz.js";
import { sendQuizToBroadcastChat } from "./quizPublish.js";

const scheduledTimeoutsByUser = new Map<number, NodeJS.Timeout[]>();

/** Минимальная пауза между постами при интервале 0 мин (Telegram flood). */
const MIN_GAP_ZERO_INTERVAL_MS = 4_000;

export function cancelScheduledQuizzesByUser(userId: number): void {
  const list = scheduledTimeoutsByUser.get(userId);
  if (list) {
    for (const t of list) clearTimeout(t);
    scheduledTimeoutsByUser.delete(userId);
  }
}

function pushTimeout(userId: number, t: NodeJS.Timeout): void {
  const list = scheduledTimeoutsByUser.get(userId) ?? [];
  list.push(t);
  scheduledTimeoutsByUser.set(userId, list);
}

/**
 * Отправляет викторины в целевой чат: первая сразу, далее с шагом intervalMinutes (0 = MIN_GAP_ZERO_INTERVAL_MS).
 */
export function scheduleQuizSeries(
  initiatorUserId: number,
  telegram: Telegram,
  prisma: PrismaClient,
  env: EnvShape,
  quizzes: GeneratedQuiz[],
  intervalMinutes: number,
  onDone: (summary: string) => void,
  onFail: (message: string) => void,
): void {
  cancelScheduledQuizzesByUser(initiatorUserId);

  if (quizzes.length === 0) {
    onDone("Нечего отправлять.");
    return;
  }

  const gapMs =
    intervalMinutes <= 0 ? MIN_GAP_ZERO_INTERVAL_MS : Math.min(24 * 60, intervalMinutes) * 60 * 1000;

  let index = 0;

  const step = (): void => {
    if (index >= quizzes.length) {
      cancelScheduledQuizzesByUser(initiatorUserId);
      onDone(`Серия завершена: отправлено ${quizzes.length} викторин.`);
      return;
    }

    const q = quizzes[index]!;
    const i = index;
    index += 1;

    void (async () => {
      const sent = await sendQuizToBroadcastChat(telegram, prisma, env, q.question, q.options, q.correctIndex);

      if (!sent.ok) {
        cancelScheduledQuizzesByUser(initiatorUserId);
        onFail(`Остановка на ${i + 1}/${quizzes.length}: ${sent.error}`);
        return;
      }

      if (index < quizzes.length) {
        const t = setTimeout(step, gapMs);
        pushTimeout(initiatorUserId, t);
      } else {
        cancelScheduledQuizzesByUser(initiatorUserId);
        onDone(
          `Серия завершена: отправлено ${quizzes.length} викторин в ${sent.targetCount > 1 ? "чаты" : "чат"}: «${sent.label}».`,
        );
      }
    })();
  };

  step();
}
