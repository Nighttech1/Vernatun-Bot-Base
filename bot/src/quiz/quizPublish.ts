import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { Telegram } from "telegraf";
import type { EnvShape } from "../env.js";
import { resolveBroadcastTargets } from "../content/targetChat.js";
import { applyListenModeToTargets } from "../content/targetChat.js";
import { upsertUserFromTelegram } from "../userSync.js";
import { QUIZ_CORRECT_XP, tryGrantXp } from "../gamification/xpGrant.js";
import { getChatRoutingSnapshot } from "../runtimeTracked.js";
import { postThreadOptsForChat } from "../games/gameThreadRouting.js";

export type QuizPollMeta = {
  correctOptionId: number;
};

const quizPollMetaByPollId = new Map<string, QuizPollMeta>();

export type SendQuizResult =
  | { ok: true; label: string; chatId: string; targetCount: number }
  | { ok: false; error: string };

/**
 * Публикует quiz-опрос во все целевые чаты (тест, основной или оба — см. BROADCAST_CHAT_MODE / auto).
 */
export async function sendQuizToBroadcastChat(
  telegram: Telegram,
  prisma: PrismaClient,
  env: EnvShape,
  question: string,
  options: readonly string[],
  correctIndex: number,
): Promise<SendQuizResult> {
  const routing = await getChatRoutingSnapshot(prisma);
  const listenForQuiz =
    routing.listenMode === "all" ? "both" : routing.listenMode;
  const targets = applyListenModeToTargets(resolveBroadcastTargets(env), env, listenForQuiz);
  if (targets.length === 0) {
    return {
      ok: false,
      error:
        "Некуда слать опрос: проверьте MAIN_CHAT_ID, BROADCAST_CHAT_MODE (auto|main|test|both) и NODE_ENV — см. /help, раздел про маршрут.",
    };
  }

  const labels: string[] = [];
  const ids: string[] = [];

  for (const route of targets) {
    const chatId = route.chatId;
    try {
      const msg = await telegram.sendQuiz(chatId, question, options, {
        correct_option_id: correctIndex,
        is_anonymous: false,
        ...postThreadOptsForChat(String(chatId), env),
      });

      const pollId = msg.poll?.id;
      if (pollId != null) {
        quizPollMetaByPollId.set(pollId, {
          correctOptionId: correctIndex,
        });
      }

      labels.push(route.label);
      ids.push(chatId);
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      console.error("sendQuizToBroadcastChat:", e);
      return {
        ok: false,
        error:
          targets.length > 1
            ? `Ошибка при отправке в один из чатов (${route.label}): ${err}`
            : err,
      };
    }
  }

  return {
    ok: true,
    label: labels.join(" + "),
    chatId: ids.join(","),
    targetCount: ids.length,
  };
}

/** Начисление драм за верные ответы на любые опросы бота (БД или ИИ). */
export function registerQuizPollAnswers(bot: Telegraf, prisma: PrismaClient): void {
  bot.on("poll_answer", async (ctx) => {
    const pa = ctx.pollAnswer;
    if (!pa) return;

    const meta = quizPollMetaByPollId.get(pa.poll_id);
    if (!meta) return;

    const user = pa.user;
    if (!user || user.is_bot) return;

    const chosen = pa.option_ids[0];
    if (chosen === undefined) return;
    if (chosen !== meta.correctOptionId) {
      return;
    }

    try {
      await upsertUserFromTelegram(prisma, user);
      const r = await tryGrantXp(prisma, user.id, { kind: "quiz", amount: QUIZ_CORRECT_XP });
      if (r.ok) {
        await prisma.user.update({
          where: { tgId: BigInt(user.id) },
          data: { pendingRankTitleSync: true },
        });
      }
    } catch (e) {
      console.error("poll_answer quiz:", e);
    }
  });
}
