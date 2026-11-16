import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import type { AiEnvKeys } from "../llm/keys.js";
import { upsertUserFromTelegram, type TelegramUserLike } from "../userSync.js";
import { isTrackedChatAsync } from "../runtimeTracked.js";
import { isUserAdminOfChat, requirePrivateClubAdmin } from "../admin/privateAuth.js";
import { gameThreadIdForChat, postThreadOptsForChat } from "./gameThreadRouting.js";
import { tryGrantXp } from "../gamification/xpGrant.js";
import { syncUserRankCustomTitle } from "../gamification/customTitleSync.js";
import { findMatchingAnswerIndex } from "./fuzzyAnswer.js";
import { canTakeAlternateTurn } from "./alternateTurn.js";
import { isSingleWordGameMessage } from "./gameMessageRules.js";
import {
  effectiveGameBehaviorPrompt,
  effectiveGameGenerationPrompt,
  effectiveGameLlmDifficulty,
  gameDifficultyDescriptionForHelp,
  resolveGameBroadcastTarget,
  type GameConfigSlice,
} from "./gameSettingsResolve.js";
import {
  llmGenerateHangmanWord,
  llmGenerateHundredToOne,
  llmGenerateJanQuiz,
} from "./llmTopicGames.js";
import { parseGame100StartCommandLine } from "./game100StartArgs.js";
import type { GameLlmDifficulty } from "./gameLlmDifficulty.js";
import type { BroadcastTarget } from "../content/targetChat.js";
import { randomBytes } from "node:crypto";

/**
 * Запуск игр и справка: личка (админ клуба); в группе — любой участник в теме «Խաղեր» (если задан MAIN_GAME_THREAD_ID / TEST_GAME_THREAD_ID или GAME_THREAD_ID),
 * иначе только администратор группы.
 */
async function assertGameSetupPermission(ctx: Context, env: EnvShape, prisma: PrismaClient): Promise<boolean> {
  const chat = ctx.chat;
  const uid = ctx.from?.id;
  if (!chat || uid == null) return false;

  if (chat.type === "private") {
    return requirePrivateClubAdmin(ctx, env);
  }

  if (chat.type === "group" || chat.type === "supergroup") {
    if (!(await isTrackedChatAsync(chat.id, env, prisma))) return false;
    const expectedThread = gameThreadIdForChat(String(chat.id), env);
    const threadId = threadIdFromContext(ctx);
    if (expectedThread != null) {
      if (threadId === expectedThread) return true;
      await ctx
        .reply(
          "Запуск и настройка игр доступны в теме форума «Խաղեր». Откройте эту тему и отправьте команду там (например /game100_help).",
        )
        .catch(() => {});
      return false;
    }
    const ok = await isUserAdminOfChat(ctx.telegram, String(chat.id), uid);
    if (!ok) {
      await ctx.reply("Нужны права администратора в этой группе.").catch(() => {});
    }
    return ok;
  }

  return false;
}

const HUNDRED_ROUND_MAX_MS = 45 * 60 * 1000;
const HANGMAN_MAX_WRONG = 8;
const JAN_QUIZ_TTL_MS = 45 * 60 * 1000;

type SessionKey = string;

function gameSessionKey(chatId: number, env: EnvShape): SessionKey {
  const tid = gameThreadIdForChat(String(chatId), env);
  return tid != null ? `${chatId}:t${tid}` : `${chatId}:open`;
}

function threadIdFromContext(ctx: Context): number | undefined {
  const msg = ctx.message;
  if (msg && "message_thread_id" in msg && msg.message_thread_id != null) {
    return msg.message_thread_id;
  }
  const cb = ctx.callbackQuery?.message;
  if (cb && "message_thread_id" in cb && cb.message_thread_id != null) {
    return cb.message_thread_id;
  }
  return undefined;
}

async function isAllowedGameChatAsync(ctx: Context, env: EnvShape, prisma: PrismaClient): Promise<boolean> {
  const chat = ctx.chat;
  if (!chat || chat.type === "private") return false;
  if (!(await isTrackedChatAsync(chat.id, env, prisma))) return false;
  const tid = gameThreadIdForChat(String(chat.id), env);
  if (tid == null) return true;
  const msg = ctx.message ?? ctx.callbackQuery?.message;
  if (!msg || !("message_thread_id" in msg)) return false;
  return msg.message_thread_id === tid;
}

const lastGameEndedAt = new Map<SessionKey, number>();

// ——— «100 к 1» серия из ЛС ———

type Multi100State = {
  targetChatId: number;
  chatType: string;
  totalRounds: number;
  currentRound: number;
  winnerDrams: number;
  rankPoints: readonly number[];
  /** Сложность генерации вопросов на всю серию (из команды старта или из настроек). */
  llmDifficulty: GameLlmDifficulty;
  totalScores: Map<number, number>;
  question: string;
  answers: string[];
  revealed: boolean[];
  /** Последний игрок, чья попытка была обработана; следующий ход только после ответа другого игрока. */
  lastProcessedUserId: number | null;
  boardMessageId: number;
  hintTimer: NodeJS.Timeout | null;
  roundTimer: NodeJS.Timeout | null;
};

const multi100ByTargetChat = new Map<string, Multi100State>();

function clearMulti100Timers(st: Multi100State): void {
  if (st.hintTimer) clearTimeout(st.hintTimer);
  if (st.roundTimer) clearTimeout(st.roundTimer);
  st.hintTimer = null;
  st.roundTimer = null;
}

function pickRandomHiddenMulti100Line(st: Multi100State): { index: number; answer: string } | null {
  const hidden = st.answers.map((a, i) => ({ a, i })).filter((_, i) => !st.revealed[i]);
  if (hidden.length === 0) return null;
  const pick = hidden[Math.floor(Math.random() * hidden.length)]!;
  return { index: pick.i, answer: pick.a };
}

function formatMulti100FirstLetterHint(index: number, answer: string, source: "timer" | "chat"): string {
  const label = source === "chat" ? "Подсказка (по команде из чата)" : "Подсказка";
  const letter = answer.slice(0, 1).toUpperCase();
  return `💡 ${label}: ответ №${index + 1} начинается на «${letter}…»`;
}

function formatMulti100Board(st: Multi100State): string {
  const lines = st.answers.map((a, i) => {
    if (st.revealed[i]) return `${i + 1}. ${a}`;
    return `${i + 1}. ${"█".repeat(Math.min(10, Math.max(3, a.length)))}`;
  });
  return (
    `🎰 Сто к одному — раунд ${st.currentRound}/${st.totalRounds}\n\n` +
    `❓ ${st.question}\n\n` +
    lines.join("\n") +
    `\n\nОтвет — одним словом в сообщении (несколько слов бот не учитывает). Ход по очереди: после ответа другого игрока снова ваш ход.`
  );
}

// ——— Виселица ———

type HangmanState = {
  mode: "per_word" | "marathon" | "race";
  word: string;
  hint: string;
  guessed: Set<string>;
  wrong: number;
  boardMessageId: number;
  chatId: number;
  threadId: number;
  chatType: string;
  perWordDrams: number;
  marathonWordIndex: number;
  marathonTotalWords: number;
  marathonSolves: Map<number, number>;
  marathonDramsPerSolved: number;
  racePoints: Map<number, number>;
  raceWordPoints: number;
  raceTarget: number;
  raceWinnerDrams: number;
  /** Чередование ходов как в «100 к 1». */
  lastGuessUserId: number | null;
};

const hangmanBySession = new Map<SessionKey, HangmanState>();

function hangmanThreadOpts(st: HangmanState): { message_thread_id?: number } {
  return st.threadId > 0 ? { message_thread_id: st.threadId } : {};
}

function buildHangmanAdminHintText(st: HangmanState): string {
  const unknown = [...st.word].filter((c) => c !== " " && !st.guessed.has(c));
  const ch =
    unknown.length > 0 ? unknown[Math.floor(Math.random() * unknown.length)]! : null;
  const tail = ch != null ? `\n\nЕщё не названа буква: «${ch.toUpperCase()}».` : "";
  return `💡 Подсказка (ведущий)\n\n${st.hint}${tail}`;
}

function formatHangmanBoard(st: HangmanState): string {
  const mask = [...st.word]
    .map((ch) => (st.guessed.has(ch) ? ch : ch === " " ? " " : "_"))
    .join(" ");
  const modeHint =
    st.mode === "marathon"
      ? `слово ${st.marathonWordIndex}/${st.marathonTotalWords}`
      : st.mode === "race"
        ? `гонка очков (цель ${st.raceTarget})`
        : "одно слово";
  return (
    `🪢 Поле чудес (${modeHint}, ошибок ${st.wrong}/${HANGMAN_MAX_WRONG})\n\n` +
    `💡 ${st.hint}\n\n` +
    `${mask}\n\n` +
    `Одно слово в сообщении (буква или слово целиком); несколько слов бот не учитывает. Ход по очереди: после хода другого игрока снова ваш.`
  );
}

// ——— Джан ———

type JanSingleState = {
  chatId: number;
  threadId: number;
  correctIndex: number;
  winnerId: number | null;
  rewardDrams: number;
};

type JanSeriesRaceBase = {
  targetChatId: number;
  threadId: number;
  chatType: string;
  scores: Map<number, number>;
  activeGameId: string | null;
};

type JanSeriesState = JanSeriesRaceBase & {
  kind: "series";
  totalRounds: number;
  currentRound: number;
  pointsPerWin: number;
  winnerDrams: number;
};

type JanRaceState = JanSeriesRaceBase & {
  kind: "race";
  target: number;
  pointsPerWin: number;
  winnerDrams: number;
};

const janById = new Map<string, JanSingleState & { flow: "single" | "series" | "race"; sk: SessionKey }>();
const janSessionActive = new Map<SessionKey, string>();
const janSeriesBySk = new Map<SessionKey, JanSeriesState>();
const janRaceBySk = new Map<SessionKey, JanRaceState>();

function shuffleOptions(
  options: readonly string[],
  correctIndex: number,
): { labels: string[]; correct: number } {
  const idx = options.map((o, i) => ({ o, isCor: i === correctIndex }));
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = idx[i]!;
    idx[i] = idx[j]!;
    idx[j] = t;
  }
  const labels = idx.map((x) => x.o);
  const correct = idx.findIndex((x) => x.isCor);
  return { labels, correct };
}

async function grantGameDrams(
  telegram: Context["telegram"],
  prisma: PrismaClient,
  env: EnvShape,
  chatId: number,
  chatType: string,
  user: TelegramUserLike,
  amount: number,
): Promise<{ ok: true; line: string } | { ok: false; line: string }> {
  await upsertUserFromTelegram(prisma, user);
  const r = await tryGrantXp(prisma, user.id, { kind: "quiz", amount });
  if (!r.ok) {
    if (r.reason === "daily_cap") {
      return { ok: false, line: "Дневной потолок драм — бонус не начислен." };
    }
    if (r.reason === "cooldown") {
      return { ok: false, line: "Кулдаун после другой игры/квиза — чуть позже." };
    }
    return { ok: false, line: "Не удалось начислить драмы (нет профиля в БД?)." };
  }

  const sync = await syncUserRankCustomTitle(telegram, prisma, env, chatId, chatType, user.id);
  if (!sync.ok) {
    await prisma.user.update({
      where: { tgId: BigInt(user.id) },
      data: { pendingRankTitleSync: true },
    });
  }

  return {
    ok: true,
    line: `+${r.added} драм (всего ${r.totalXp}).${r.rankIncreased ? " Новый ранг — подпись обновим." : ""}`,
  };
}

function assertCooldown(env: EnvShape, sk: SessionKey): string | null {
  const last = lastGameEndedAt.get(sk) ?? 0;
  const delta = Date.now() - last;
  if (delta < env.gameCooldownBetweenMs) {
    const sec = Math.ceil((env.gameCooldownBetweenMs - delta) / 1000);
    return `⏳ Пауза между играми: ещё ~${sec} с.`;
  }
  return null;
}

function pickTopScorers(scores: Map<number, number>): { userIds: number[]; max: number } {
  let max = -1;
  for (const v of scores.values()) max = Math.max(max, v);
  if (max <= 0) return { userIds: [], max: 0 };
  return { userIds: [...scores.entries()].filter(([, v]) => v === max).map(([u]) => u), max };
}

async function splitDramsToWinners(
  telegram: Context["telegram"],
  prisma: PrismaClient,
  env: EnvShape,
  chatId: number,
  chatType: string,
  userIds: number[],
  totalPool: number,
): Promise<string> {
  if (userIds.length === 0) return "Победителя нет (никто не набрал очков).";
  const each = Math.floor(totalPool / userIds.length);
  const lines: string[] = [];
  for (const uid of userIds) {
    try {
      const m = await telegram.getChatMember(chatId, uid);
      const u = m.user;
      const g = await grantGameDrams(telegram, prisma, env, chatId, chatType, u, each);
      lines.push(`@${u.username ?? String(uid)}: ${g.line}`);
    } catch (e) {
      console.error("splitDramsToWinners:", uid, e);
      lines.push(`${uid}: ошибка начисления`);
    }
  }
  return `Приз ${totalPool} драм делится на ${userIds.length}:\n${lines.join("\n")}`;
}

export function registerTopicGames(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
): void {
  async function loadGameCfgSlice(): Promise<GameConfigSlice> {
    return prisma.contentConfig.findUnique({
      where: { id: 1 },
      select: {
        gamesRouteTestOnly: true,
        gameLlmGenerationPromptOverride: true,
        gameLlmBehaviorPromptOverride: true,
        gameLlmDifficultyOverride: true,
      },
    });
  }

  function gameGen(cfg: GameConfigSlice) {
    return effectiveGameGenerationPrompt(env.promptGenerationQuestion, cfg?.gameLlmGenerationPromptOverride);
  }
  function gameBeh(cfg: GameConfigSlice) {
    return effectiveGameBehaviorPrompt(env.promptBotBehavior, cfg?.gameLlmBehaviorPromptOverride);
  }
  function gameDiff(cfg: GameConfigSlice) {
    return effectiveGameLlmDifficulty(env.gameLlmDifficulty, cfg?.gameLlmDifficultyOverride);
  }

  function anyBlockingGame(sk: SessionKey, targetChatId: number): boolean {
    if (multi100ByTargetChat.has(String(targetChatId))) return true;
    if (hangmanBySession.has(sk)) return true;
    if (janSessionActive.has(sk)) return true;
    if (janSeriesBySk.has(sk)) return true;
    if (janRaceBySk.has(sk)) return true;
    return false;
  }

  /** stop / hint / next: только отслеживаемый чат и тот же chatId, куда уходит игра по настройкам. */
  async function assertGame100PlayerInTargetChat(ctx: Context): Promise<BroadcastTarget | null> {
    const chat = ctx.chat;
    if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) {
      await ctx
        .reply(
          "Команды /game100_stop, /game100_hint и /game100_next отправляют в том клубном чате (тестовом или основном), куда бот шлёт «Сто к одному» и где видны вопросы.",
        )
        .catch(() => {});
      return null;
    }
    if (!(await isTrackedChatAsync(chat.id, env, prisma))) {
      await ctx.reply("Бот не отслеживает этот чат.").catch(() => {});
      return null;
    }
    const cfgGate = await loadGameCfgSlice();
    const routeGate = resolveGameBroadcastTarget(env, cfgGate);
    if (!routeGate) {
      await ctx.reply("Игра не настроена: в настройках не указан целевой чат.").catch(() => {});
      return null;
    }
    if (String(chat.id) !== routeGate.chatId) {
      await ctx
        .reply(
          "Сейчас серия «Сто к одному» по настройкам бота идёт в другом чате. Откройте тот чат и отправьте команду там.",
        )
        .catch(() => {});
      return null;
    }
    return routeGate;
  }

  // ——— Джан callback ———
  bot.action(/^jq_([a-f0-9]{8})_([0-3])$/, async (ctx) => {
    if (!(await isAllowedGameChatAsync(ctx, env, prisma))) return;
    const chat = ctx.chat;
    if (!chat || chat.type === "private") return;
    const sk = gameSessionKey(chat.id, env);
    const gameId = ctx.match[1]!;
    const choice = Number(ctx.match[2]!);
    const st = janById.get(gameId);
    if (!st || st.winnerId != null) {
      await ctx.answerCbQuery("Уже есть победитель.").catch(() => {});
      return;
    }
    if (chat.id !== st.chatId) {
      await ctx.answerCbQuery().catch(() => {});
      return;
    }
    const from = ctx.from;
    if (!from || from.is_bot) {
      await ctx.answerCbQuery().catch(() => {});
      return;
    }
    if (choice !== st.correctIndex) {
      await ctx.answerCbQuery("Мимо.").catch(() => {});
      return;
    }

    st.winnerId = from.id;
    janById.delete(gameId);
    janSessionActive.delete(sk);

    const msg = ctx.callbackQuery.message;
    if (!msg || !("message_id" in msg)) {
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    const threadOpts = st.threadId > 0 ? { message_thread_id: st.threadId } : {};

    try {
      await ctx.telegram.editMessageReplyMarkup(chat.id, msg.message_id, undefined, {
        inline_keyboard: [],
      });
    } catch (e) {
      console.error("jan edit markup:", e);
    }

    if (st.flow === "single") {
      const g = await grantGameDrams(ctx.telegram, prisma, env, st.chatId, chat.type, from, st.rewardDrams);
      await ctx.telegram
        .sendMessage(chat.id, `✅ @${from.username ?? "игрок"} первым угадал!\n${g.line}`, {
          ...threadOpts,
          reply_parameters: { message_id: msg.message_id },
        })
        .catch(() => {});
      lastGameEndedAt.set(sk, Date.now());
    } else if (st.flow === "series") {
      const ser = janSeriesBySk.get(sk);
      if (ser) {
        ser.activeGameId = null;
        ser.scores.set(from.id, (ser.scores.get(from.id) ?? 0) + ser.pointsPerWin);
        const { userIds, max } = pickTopScorers(ser.scores);
        await ctx.telegram
          .sendMessage(
            chat.id,
            `✅ Раунд ${ser.currentRound}/${ser.totalRounds}: +${ser.pointsPerWin} очков @${from.username ?? "игрок"}. Таблица: ${formatScores(ser.scores)}`,
            { ...threadOpts, reply_parameters: { message_id: msg.message_id } },
          )
          .catch(() => {});

        if (ser.currentRound >= ser.totalRounds) {
          janSeriesBySk.delete(sk);
          janSessionActive.delete(sk);
          lastGameEndedAt.set(sk, Date.now());
          const text =
            userIds.length > 0
              ? await splitDramsToWinners(
                  ctx.telegram,
                  prisma,
                  env,
                  ser.targetChatId,
                  ser.chatType,
                  userIds,
                  ser.winnerDrams,
                )
              : "Никто не накопил очки — драмы не начислены.";
          await ctx.telegram.sendMessage(chat.id, `🏁 Серия Джан завершена. Лидеры (${max} очк.):\n${text}`, threadOpts).catch(() => {});
        } else {
          ser.currentRound += 1;
          void postJanQuestion(ctx.telegram, chat.id, ser.chatType, st.threadId, sk, "series", ser);
        }
      }
    } else if (st.flow === "race") {
      const race = janRaceBySk.get(sk);
      if (race) {
        race.activeGameId = null;
        const prev = race.scores.get(from.id) ?? 0;
        const next = prev + race.pointsPerWin;
        race.scores.set(from.id, next);
        await ctx.telegram
          .sendMessage(
            chat.id,
            `✅ +${race.pointsPerWin} очков @${from.username ?? "игрок"} (всего ${next}/${race.target}).`,
            { ...threadOpts, reply_parameters: { message_id: msg.message_id } },
          )
          .catch(() => {});

        if (next >= race.target) {
          janRaceBySk.delete(sk);
          janSessionActive.delete(sk);
          lastGameEndedAt.set(sk, Date.now());
          const g = await grantGameDrams(ctx.telegram, prisma, env, race.targetChatId, race.chatType, from, race.winnerDrams);
          await ctx.telegram
            .sendMessage(chat.id, `🏆 Гонка Джан: @${from.username ?? "игрок"} первым достиг ${race.target} очков!\n${g.line}`, threadOpts)
            .catch(() => {});
        } else {
          void postJanQuestion(ctx.telegram, chat.id, race.chatType, st.threadId, sk, "race", race);
        }
      }
    }

    await ctx.answerCbQuery("Верно!").catch(() => {});
  });

  function formatScores(m: Map<number, number>): string {
    const rows = [...m.entries()].sort((a, b) => b[1] - a[1]);
    return rows.length ? rows.map(([id, s]) => `${id}:${s}`).join(", ") : "—";
  }

  async function postJanQuestion(
    telegram: Context["telegram"],
    chatId: number,
    chatType: string,
    threadId: number,
    sk: SessionKey,
    flow: "series" | "race",
    ctxState: JanSeriesState | JanRaceState,
  ): Promise<void> {
    const cfg = await loadGameCfgSlice();
    const gen = await llmGenerateJanQuiz(aiKeys, gameGen(cfg), gameBeh(cfg), gameDiff(cfg));
    const threadOpts = threadId > 0 ? { message_thread_id: threadId } : {};
    if (!gen.ok) {
      await telegram.sendMessage(chatId, `Нейросеть не выдала вопрос: ${gen.error}`, threadOpts).catch(() => {});
      if (flow === "series") janSeriesBySk.delete(sk);
      else janRaceBySk.delete(sk);
      janSessionActive.delete(sk);
      return;
    }

    const { labels, correct } = shuffleOptions(gen.pack.options, gen.pack.correctIndex);
    const gameId = randomBytes(4).toString("hex");
    const keyboard = {
      inline_keyboard: labels.map((label, i) => [
        { text: `${i + 1}. ${label.slice(0, 60)}`, callback_data: `jq_${gameId}_${i}` },
      ]),
    };

    janById.set(gameId, {
      chatId,
      threadId,
      correctIndex: correct,
      winnerId: null,
      rewardDrams: 0,
      flow,
      sk,
    });
    ctxState.activeGameId = gameId;
    janSessionActive.set(sk, gameId);

    setTimeout(() => {
      if (!janById.has(gameId)) return;
      janById.delete(gameId);
      janSessionActive.delete(sk);
      ctxState.activeGameId = null;
      if (flow === "series") janSeriesBySk.delete(sk);
      if (flow === "race") janRaceBySk.delete(sk);
      void telegram.sendMessage(chatId, "⏱ Вопрос снят по времени — серия/гонка остановлена.", threadOpts).catch(() => {});
    }, JAN_QUIZ_TTL_MS);

    const roundLabel =
      flow === "series" && "currentRound" in ctxState
        ? `Раунд ${ctxState.currentRound}/${ctxState.totalRounds}. `
        : "";
    await telegram
      .sendMessage(
        chatId,
        `🧠 Джан-Квиз. ${roundLabel}${gen.pack.question}`,
        { ...threadOpts, reply_markup: keyboard },
      )
      .catch((e) => {
        console.error("postJanQuestion:", e);
        janById.delete(gameId);
        janSessionActive.delete(sk);
      });
  }

  // ——— ЛС: старт «100 к 1» ———
  bot.command("game100_help", async (ctx) => {
    if (!(await assertGameSetupPermission(ctx, env, prisma))) return;
    const helpCfg = await loadGameCfgSlice();
    await ctx.reply(
      "🎰 Сто к одному (несколько раундов подряд)\n\n" +
        "/game100_start — число раундов, приз победителю в драмах и по желанию сложность армянскими словами: հեշտ (легко), նորմալ, դժվար или фраза «վազեք տղերք» (очень сложно). Пример: /game100_start 5 100 հեշտ. Если сложность не указать — берётся уровень из общих настроек игр.\n" +
        "Вопросы и таблицы очков уходят в тестовый или основной чат клуба, как настроено у бота.\n\n" +
        "Любой участник может прямо в том чате, куда бот отправляет эту игру (где видны раунды), написать /game100_stop, /game100_hint или /game100_next: остановить серию, подсказка по одной из закрытых строк (первая буква ответа) или переход к следующему раунду с сохранением очков.\n\n" +
        "Ответы в группе — одним словом в сообщении, иначе бот не реагирует. Ход по очереди. После каждого раунда в чате показывается таблица очков.\n\n" +
        "Запустить серию можно только из темы форума «Խաղեր» (если администраторы задали номер этой темы в настройках). В остальной части группы старт — только у администратора. Из личного чата с ботом серию может запустить администратор клуба.\n" +
        "Если в настройках указан номер темы — сообщения игры идут только в эту тему.\n\n" +
        `${gameDifficultyDescriptionForHelp(env, helpCfg)}\n` +
        "Другие настройки игр: /game_settings",
    );
  });

  bot.command("game100_start", async (ctx) => {
    if (!(await assertGameSetupPermission(ctx, env, prisma))) return;

    const cfg = await loadGameCfgSlice();
    const route = resolveGameBroadcastTarget(env, cfg);
    if (!route) {
      await ctx.reply("Некуда отправить игру: на рабочем сервере должен быть указан основной чат клуба в настройках.");
      return;
    }
    const chatIdStr = route.chatId;
    const chatIdNum = Number(route.chatId);
    if (multi100ByTargetChat.has(route.chatId)) {
      await ctx.reply("В этом чате уже идёт серия «100 к 1». Дождитесь конца.");
      return;
    }
    const sk = gameSessionKey(chatIdNum, env);
    if (anyBlockingGame(sk, chatIdNum)) {
      await ctx.reply("В чате уже активна другая игра (виселица или Джан).");
      return;
    }

    const text = ctx.message && "text" in ctx.message ? ctx.message.text.trim() : "";
    const parsedStart = parseGame100StartCommandLine(
      text,
      { rounds: env.game100DefaultRounds, winnerDrams: env.game100WinnerDrams },
      ctx.botInfo?.username,
    );
    const rounds = parsedStart.rounds;
    const winnerDrams = parsedStart.winnerDrams;
    const seriesDiff = parsedStart.sessionDifficulty ?? gameDiff(cfg);
    const rankPoints = env.game100RankPoints;
    if (rankPoints.length !== 5) {
      await ctx.reply("Ошибка в настройках очков за места в игре «Сто к одному»: нужно ровно пять целых чисел.");
      return;
    }

    const diffArm: Record<GameLlmDifficulty, string> = {
      easy: "հեշտ",
      normal: "նորմալ",
      hard: "դժվար",
      very_hard: "վազեք տղերք",
    };
    const diffNote = parsedStart.sessionDifficulty
      ? `Сложность серии: ${diffArm[seriesDiff]}.`
      : `Сложность серии — из общих настроек (сейчас это уровень «${diffArm[seriesDiff]}»).`;

    await ctx.reply(`⏳ Запускаю ${rounds} раунд(ов), приз ${winnerDrams} драм. ${diffNote} Генерирую первый вопрос…`);

    const gen = await llmGenerateHundredToOne(aiKeys, gameGen(cfg), gameBeh(cfg), seriesDiff);
    if (!gen.ok) {
      await ctx.reply(`Нейросеть не смогла выдать вопрос: ${gen.error}`);
      return;
    }

    let chatType = "supergroup";
    try {
      const ch = await ctx.telegram.getChat(route.chatId);
      if (ch.type === "group" || ch.type === "supergroup") chatType = ch.type;
    } catch {
      /* ok */
    }

    const revealed = [false, false, false, false, false];
    const st: Multi100State = {
      targetChatId: chatIdNum,
      chatType,
      totalRounds: rounds,
      currentRound: 1,
      winnerDrams,
      rankPoints,
      llmDifficulty: seriesDiff,
      totalScores: new Map(),
      question: gen.pack.question,
      answers: gen.pack.answers,
      revealed,
      lastProcessedUserId: null,
      boardMessageId: 0,
      hintTimer: null,
      roundTimer: null,
    };

    const intro =
      `🎰 Сто к одному — серия из ${rounds} раундов.\n` +
      `Победитель (больше всего игровых очков) получит ${winnerDrams} драм.\n\n` +
      `Ответы — одним словом в сообщении. Ход по очереди (подряд не два раза подряд). После каждого раунда — таблица очков в чате.`;

    await ctx.telegram.sendMessage(route.chatId, intro, postThreadOptsForChat(chatIdStr, env)).catch(() => {});

    const sent = await ctx.telegram
      .sendMessage(route.chatId, formatMulti100Board(st), { ...postThreadOptsForChat(chatIdStr, env) })
      .catch(() => null);
    if (!sent) {
      await ctx.reply("Не удалось отправить сообщение в группу (проверьте, что бот в чате).");
      return;
    }
    st.boardMessageId = sent.message_id;
    armMulti100RoundTimers(ctx.telegram, route.chatId, st, env);
    multi100ByTargetChat.set(route.chatId, st);
    await ctx.reply("Игра запущена в группе.");
  });

  bot.command("game100_stop", async (ctx) => {
    const route = await assertGame100PlayerInTargetChat(ctx);
    if (!route) return;
    const st = multi100ByTargetChat.get(route.chatId);
    if (!st) {
      await ctx.reply("Сейчас нет активной серии «Сто к одному» в целевом чате.");
      return;
    }
    await ctx.telegram
      .sendMessage(route.chatId, "🛑 Остановка серии «Сто к одному» по команде из чата…", postThreadOptsForChat(route.chatId, env))
      .catch(() => {});
    await finishMulti100Series(prisma, env, ctx.telegram, route.chatId, st, { adminForced: true });
    await ctx.reply("Серия снята. Драмы получают лидеры по игровым очкам (как в обычном финале).");
  });

  bot.command("game100_hint", async (ctx) => {
    const route = await assertGame100PlayerInTargetChat(ctx);
    if (!route) return;
    const st = multi100ByTargetChat.get(route.chatId);
    if (!st) {
      await ctx.reply("Нет активной серии «Сто к одному» в целевом чате.");
      return;
    }
    const picked = pickRandomHiddenMulti100Line(st);
    if (!picked) {
      await ctx.reply("Все строки уже открыты — подсказка не нужна.");
      return;
    }
    const line = formatMulti100FirstLetterHint(picked.index, picked.answer, "chat");
    const ok = await ctx.telegram.sendMessage(route.chatId, line, postThreadOptsForChat(route.chatId, env)).catch(() => null);
    if (!ok) {
      await ctx.reply("Не удалось отправить подсказку в группу.");
      return;
    }
    await ctx.reply("Подсказка отправлена в чат игры.");
  });

  bot.command("game100_next", async (ctx) => {
    const route = await assertGame100PlayerInTargetChat(ctx);
    if (!route) return;
    const st = multi100ByTargetChat.get(route.chatId);
    if (!st) {
      await ctx.reply("Нет активной серии «Сто к одному».");
      return;
    }
    await proceedMulti100AfterRoundEnd(
      ctx.telegram,
      route.chatId,
      st,
      `⏭ Раунд ${st.currentRound}/${st.totalRounds} завершён по команде из чата — очки сохраняются.`,
    );
    await ctx.reply("В группе: таблица очков и следующий раунд (или финал серии).");
  });

  function armMulti100RoundTimers(
    telegram: Context["telegram"],
    chatIdStr: string,
    st: Multi100State,
    e: EnvShape,
  ): void {
    clearMulti100Timers(st);
    st.hintTimer = setTimeout(() => {
      const live = multi100ByTargetChat.get(chatIdStr);
      if (live !== st) return;
      const picked = pickRandomHiddenMulti100Line(live);
      if (!picked) return;
      const hint = formatMulti100FirstLetterHint(picked.index, picked.answer, "timer");
      void telegram.sendMessage(chatIdStr, hint, postThreadOptsForChat(chatIdStr, e)).catch(() => {});
    }, e.gameHintTimeoutMs);

    st.roundTimer = setTimeout(() => {
      void advanceMulti100AfterTimeout(telegram, chatIdStr, st);
    }, HUNDRED_ROUND_MAX_MS);
  }

  async function advanceMulti100AfterTimeout(
    telegram: Context["telegram"],
    chatIdStr: string,
    st: Multi100State,
  ): Promise<void> {
    const live = multi100ByTargetChat.get(chatIdStr);
    if (live !== st) return;
    await proceedMulti100AfterRoundEnd(
      telegram,
      chatIdStr,
      st,
      `⏱ Раунд ${st.currentRound}/${st.totalRounds} завершён по времени.`,
    );
  }

  async function finishMulti100Series(
    prisma: PrismaClient,
    env: EnvShape,
    telegram: Context["telegram"],
    chatIdStr: string,
    st: Multi100State,
    opts?: { adminForced?: boolean },
  ): Promise<void> {
    clearMulti100Timers(st);
    multi100ByTargetChat.delete(chatIdStr);
    lastGameEndedAt.set(gameSessionKey(st.targetChatId, env), Date.now());
    const { userIds, max } = pickTopScorers(st.totalScores);
    const pool = st.winnerDrams;
    if (userIds.length === 0 || max <= 0) {
      const head = opts?.adminForced ? "🛑 Серия остановлена по команде из чата." : "🏁 Серия завершена.";
      await telegram.sendMessage(chatIdStr, `${head} Победителя нет (никто не набрал очков).`, postThreadOptsForChat(chatIdStr, env)).catch(() => {});
      return;
    }
    const text = await splitDramsToWinners(telegram, prisma, env, st.targetChatId, st.chatType, userIds, pool);
    const head = opts?.adminForced
      ? "🛑 Сто к одному: серия остановлена по команде из чата."
      : `🏁 Сто к одному: итог ${st.totalRounds} раундов.`;
    await telegram
      .sendMessage(chatIdStr, `${head} Макс. очков: ${max}.\n${text}`, postThreadOptsForChat(chatIdStr, env))
      .catch(() => {});
  }

  async function formatMulti100ScoresLines(
    telegram: Context["telegram"],
    chatMemberChatId: number,
    totalScores: Map<number, number>,
  ): Promise<string> {
    const rows = [...totalScores.entries()].filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]);
    if (rows.length === 0) return "Пока нет игровых очков.";
    const lines: string[] = [];
    for (let i = 0; i < rows.length; i++) {
      const [uid, sc] = rows[i]!;
      let label = `id:${uid}`;
      try {
        const m = await telegram.getChatMember(chatMemberChatId, uid);
        const u = m.user;
        label = u.username ? `@${u.username}` : u.first_name || label;
      } catch {
        /* не в чате */
      }
      lines.push(`${i + 1}. ${label} — ${sc}`);
    }
    return lines.join("\n");
  }

  async function sendMulti100ScoreTable(
    telegram: Context["telegram"],
    chatIdStr: string,
    st: Multi100State,
  ): Promise<void> {
    const body = await formatMulti100ScoresLines(telegram, st.targetChatId, st.totalScores);
    await telegram
      .sendMessage(
        chatIdStr,
        `📊 Таблица очков (после раунда ${st.currentRound}/${st.totalRounds}):\n${body}`,
        postThreadOptsForChat(chatIdStr, env),
      )
      .catch(() => {});
  }

  async function proceedMulti100AfterRoundEnd(
    telegram: Context["telegram"],
    chatIdStr: string,
    st: Multi100State,
    headline: string,
  ): Promise<void> {
    const live = multi100ByTargetChat.get(chatIdStr);
    if (live !== st) return;
    clearMulti100Timers(st);
    await telegram.sendMessage(chatIdStr, headline, postThreadOptsForChat(chatIdStr, env)).catch(() => {});
    await sendMulti100ScoreTable(telegram, chatIdStr, st);
    st.currentRound += 1;
    if (st.currentRound > st.totalRounds) {
      await finishMulti100Series(prisma, env, telegram, chatIdStr, st);
      return;
    }
    const cfgRound = await loadGameCfgSlice();
    const gen = await llmGenerateHundredToOne(aiKeys, gameGen(cfgRound), gameBeh(cfgRound), st.llmDifficulty);
    if (!gen.ok) {
      multi100ByTargetChat.delete(chatIdStr);
      await telegram.sendMessage(chatIdStr, `Серия прервана: нейросеть ${gen.error}`, postThreadOptsForChat(chatIdStr, env)).catch(() => {});
      return;
    }
    st.question = gen.pack.question;
    st.answers = gen.pack.answers;
    st.revealed = [false, false, false, false, false];
    st.lastProcessedUserId = null;
    const sent = await telegram.sendMessage(chatIdStr, formatMulti100Board(st), postThreadOptsForChat(chatIdStr, env)).catch(() => null);
    if (!sent) {
      multi100ByTargetChat.delete(chatIdStr);
      return;
    }
    st.boardMessageId = sent.message_id;
    armMulti100RoundTimers(telegram, chatIdStr, st, env);
  }

  async function maybeAdvanceMulti100Round(
    ctx: Context,
    chatIdStr: string,
    st: Multi100State,
  ): Promise<void> {
    if (!st.revealed.every(Boolean)) return;
    await proceedMulti100AfterRoundEnd(
      ctx.telegram,
      chatIdStr,
      st,
      `✅ Раунд ${st.currentRound}/${st.totalRounds} закрыт полностью.`,
    );
  }

  // ——— ЛС: виселица ———
  bot.command("gamehang_help", async (ctx) => {
    if (!(await assertGameSetupPermission(ctx, env, prisma))) return;
    const hangHelpCfg = await loadGameCfgSlice();
    await ctx.reply(
      "🪢 Поле чудес (виселица). Режим подсчёта драм задаётся в файле настроек на сервере:\n" +
        "• одно слово — угадали слово, сразу начисляются драмы по правилам на сервере;\n" +
        "• марафон — несколько слов подряд; в конце драмы пропорционально числу угаданных слов;\n" +
        "• гонка — за каждое угаданное слово очки; кто первым дойдёт до цели, получает приз в драмах (числа задаются в настройках).\n\n" +
        "В чате пишите одно слово в сообщении, иначе бот не реагирует. Ход по очереди, как в «Сто к одному».\n" +
        "/gamehang_stop — только в личном чате с ботом: остановить игру. В марафоне и гонке драмы лидерам; в режиме одного слова без угаданного слова драм нет.\n" +
        "/gamehang_hint — только в личном чате: в чат игры уйдут текст подсказки и случайная ещё не названная буква.\n\n" +
        "Слово и подсказка каждый раз приходят от нейросети, а не из готового списка.\n" +
        `${gameDifficultyDescriptionForHelp(env, hangHelpCfg)}\n` +
        "Другие настройки: /game_settings\n\n" +
        "Запуск: /gamehang_start",
    );
  });

  bot.command("gamehang_start", async (ctx) => {
    if (!(await assertGameSetupPermission(ctx, env, prisma))) return;
    const cfg = await loadGameCfgSlice();
    const route = resolveGameBroadcastTarget(env, cfg);
    if (!route) {
      await ctx.reply("Некуда отправить игру: на рабочем сервере должен быть указан основной чат клуба в настройках.");
      return;
    }
    const chatIdNum = Number(route.chatId);
    const sk = gameSessionKey(chatIdNum, env);
    if (anyBlockingGame(sk, chatIdNum)) {
      await ctx.reply("В чате уже идёт игра.");
      return;
    }
    const cd = assertCooldown(env, sk);
    if (cd) {
      await ctx.reply(cd);
      return;
    }

    let chatType = "supergroup";
    try {
      const ch = await ctx.telegram.getChat(route.chatId);
      if (ch.type === "group" || ch.type === "supergroup") chatType = ch.type;
    } catch {
      /* ok */
    }

    await ctx.reply("⏳ Загадываю слово через нейросеть…");
    const gen = await llmGenerateHangmanWord(aiKeys, gameGen(cfg), gameBeh(cfg), gameDiff(cfg));
    if (!gen.ok) {
      await ctx.reply(gen.error);
      return;
    }

    const mode = env.hangmanScoringMode;
    const threadId = gameThreadIdForChat(route.chatId, env) ?? 0;
    const st: HangmanState = {
      mode,
      word: gen.word,
      hint: gen.hint,
      guessed: new Set(),
      wrong: 0,
      boardMessageId: 0,
      chatId: chatIdNum,
      threadId,
      chatType,
      perWordDrams: env.hangmanDramsPerWord,
      marathonWordIndex: 1,
      marathonTotalWords: env.hangmanMarathonWords,
      marathonSolves: new Map(),
      marathonDramsPerSolved: env.hangmanMarathonDramsPerSolved,
      racePoints: new Map(),
      raceWordPoints: env.hangmanRaceWordPoints,
      raceTarget: env.hangmanRaceTarget,
      raceWinnerDrams: env.hangmanRaceWinnerDrams,
      lastGuessUserId: null,
    };

    const sent = await ctx.telegram
      .sendMessage(route.chatId, formatHangmanBoard(st), postThreadOptsForChat(route.chatId, env))
      .catch(() => null);
    if (!sent) {
      await ctx.reply("Не удалось отправить в группу.");
      return;
    }
    st.boardMessageId = sent.message_id;
    hangmanBySession.set(sk, st);
    await ctx.reply("Виселица запущена.");
  });

  async function finishHangmanForced(
    telegram: Context["telegram"],
    sk: SessionKey,
    st: HangmanState,
  ): Promise<void> {
    hangmanBySession.delete(sk);
    lastGameEndedAt.set(sk, Date.now());
    const tOpts = hangmanThreadOpts(st);
    if (st.mode === "per_word") {
      await telegram
        .sendMessage(
          st.chatId,
          "🛑 Поле чудес остановлено админом. Слово не угадано — драмы не начисляем.",
          tOpts,
        )
        .catch(() => {});
      return;
    }
    if (st.mode === "marathon") {
      const lines: string[] = [];
      for (const [uid, cnt] of st.marathonSolves) {
        if (cnt <= 0) continue;
        try {
          const m = await telegram.getChatMember(st.chatId, uid);
          const dr = cnt * st.marathonDramsPerSolved;
          const g = await grantGameDrams(telegram, prisma, env, st.chatId, st.chatType, m.user, dr);
          lines.push(`@${m.user.username ?? String(uid)}: ${cnt} слов → ${g.line}`);
        } catch (e) {
          console.error(e);
        }
      }
      await telegram
        .sendMessage(
          st.chatId,
          `🛑 Марафон остановлен админом.\n${lines.length ? lines.join("\n") : "Нет угаданных слов — драмы не начислены."}`,
          tOpts,
        )
        .catch(() => {});
      return;
    }
    const { userIds, max } = pickTopScorers(st.racePoints);
    if (userIds.length === 0 || max <= 0) {
      await telegram
        .sendMessage(st.chatId, "🛑 Гонка остановлена админом. Очков нет — драмы не начислены.", tOpts)
        .catch(() => {});
      return;
    }
    const text = await splitDramsToWinners(telegram, prisma, env, st.chatId, st.chatType, userIds, st.raceWinnerDrams);
    await telegram
      .sendMessage(st.chatId, `🛑 Гонка остановлена админом. Лидеры (${max} очк.):\n${text}`, tOpts)
      .catch(() => {});
  }

  bot.command("gamehang_stop", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const cfg = await loadGameCfgSlice();
    const route = resolveGameBroadcastTarget(env, cfg);
    if (!route) {
      await ctx.reply("Некуда относится игра.");
      return;
    }
    const sk = gameSessionKey(Number(route.chatId), env);
    const st = hangmanBySession.get(sk);
    if (!st) {
      await ctx.reply("Сейчас нет активной виселицы в целевом чате.");
      return;
    }
    await ctx.telegram.sendMessage(route.chatId, "🛑 Админ останавливает «Поле чудес»…", postThreadOptsForChat(route.chatId, env)).catch(() => {});
    await finishHangmanForced(ctx.telegram, sk, st);
    await ctx.reply("Игра остановлена; начисления по правилам стопа выполнены (см. сообщение в группе).");
  });

  bot.command("gamehang_hint", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const cfg = await loadGameCfgSlice();
    const route = resolveGameBroadcastTarget(env, cfg);
    if (!route) {
      await ctx.reply("Некуда слать подсказку.");
      return;
    }
    const sk = gameSessionKey(Number(route.chatId), env);
    const st = hangmanBySession.get(sk);
    if (!st) {
      await ctx.reply("Нет активной виселицы в целевом чате.");
      return;
    }
    const text = buildHangmanAdminHintText(st);
    const ok = await ctx.telegram.sendMessage(route.chatId, text, postThreadOptsForChat(route.chatId, env)).catch(() => null);
    if (!ok) {
      await ctx.reply("Не удалось отправить подсказку в группу.");
      return;
    }
    await ctx.reply("Подсказка отправлена в чат игры.");
  });

  // ——— ЛС: Джан серия / гонка ———
  bot.command("jan_help", async (ctx) => {
    if (!(await assertGameSetupPermission(ctx, env, prisma))) return;
    const janHelpCfg = await loadGameCfgSlice();
    await ctx.reply(
      "🧠 Джан-квиз\n" +
        "• Режим «один вопрос» — администратор в группе вызывает /gamejan или /djan_quiz.\n" +
        "• Режим «серия» — /jan_start, можно указать число раундов и драмы победителю; запуск из личного чата или из темы в группе клуба.\n" +
        "• Режим «гонка» — /jan_start; кто первым наберёт нужное число очков, получает приз (цель задана в настройках на сервере).\n\n" +
        "Вопрос и варианты ответа каждый раз строит нейросеть, а не заготовки в коде.\n" +
        `${gameDifficultyDescriptionForHelp(env, janHelpCfg)}\n` +
        "Настройки: /game_settings",
    );
  });

  bot.command("jan_start", async (ctx) => {
    if (!(await assertGameSetupPermission(ctx, env, prisma))) return;
    if (env.janMode === "single") {
      await ctx.reply("Сейчас включён режим одного вопроса в группе — администратор вызывает /gamejan или /djan_quiz прямо в чате.");
      return;
    }
    const cfg = await loadGameCfgSlice();
    const route = resolveGameBroadcastTarget(env, cfg);
    if (!route) {
      await ctx.reply("Некуда отправить: на рабочем сервере в настройках должен быть указан основной чат клуба.");
      return;
    }
    const chatIdNum = Number(route.chatId);
    const sk = gameSessionKey(chatIdNum, env);
    if (anyBlockingGame(sk, chatIdNum)) {
      await ctx.reply("В чате уже идёт игра.");
      return;
    }
    const cd = assertCooldown(env, sk);
    if (cd) {
      await ctx.reply(cd);
      return;
    }

    let chatType = "supergroup";
    try {
      const ch = await ctx.telegram.getChat(route.chatId);
      if (ch.type === "group" || ch.type === "supergroup") chatType = ch.type;
    } catch {
      /* ok */
    }

    const threadId = gameThreadIdForChat(route.chatId, env) ?? 0;
    const text = ctx.message && "text" in ctx.message ? ctx.message.text.trim() : "";
    const parts = text.split(/\s+/).slice(1);

    if (env.janMode === "series") {
      const totalRounds = Math.max(1, parseInt(parts[0] ?? "", 10) || env.janSeriesRounds);
      const winnerDrams = Math.max(0, parseInt(parts[1] ?? "", 10) || env.janSeriesWinnerDrams);
      const ser: JanSeriesState = {
        kind: "series",
        targetChatId: chatIdNum,
        threadId,
        chatType,
        scores: new Map(),
        activeGameId: null,
        totalRounds,
        currentRound: 1,
        pointsPerWin: env.janSeriesPointsPerWin,
        winnerDrams,
      };
      janSeriesBySk.set(sk, ser);
      janSessionActive.set(sk, "pending");
      await ctx.reply(`Серия Джан: ${totalRounds} вопросов, приз ${winnerDrams} драм. Первый вопрос…`);
      await postJanQuestion(ctx.telegram, chatIdNum, chatType, threadId, sk, "series", ser);
      return;
    }

    if (env.janMode === "race") {
      const race: JanRaceState = {
        kind: "race",
        targetChatId: chatIdNum,
        threadId,
        chatType,
        scores: new Map(),
        activeGameId: null,
        target: env.janRaceTarget,
        pointsPerWin: env.janRacePointsPerWin,
        winnerDrams: env.janRaceWinnerDrams,
      };
      janRaceBySk.set(sk, race);
      janSessionActive.set(sk, "pending");
      await ctx.reply(`Гонка Джан: цель ${race.target} очков, +${race.pointsPerWin} за верный ответ, приз ${race.winnerDrams} драм.`);
      await postJanQuestion(ctx.telegram, chatIdNum, chatType, threadId, sk, "race", race);
    }
  });

  // ——— Группа: подсказки по старым командам ———
  bot.command("game100", async (ctx) => {
    if (ctx.chat?.type === "private") return;
    if (!(await isTrackedChatAsync(ctx.chat?.id, env, prisma))) return;
    await ctx.reply(
      "Серию «Сто к одному» запускают командой /game100_start (в теме «Խաղեր» — любой участник; в остальном чате — администратор). Справка: /game100_help",
    );
  });
  bot.command("sto_k_odnomu", async (ctx) => {
    if (ctx.chat?.type === "private") return;
    if (!(await isTrackedChatAsync(ctx.chat?.id, env, prisma))) return;
    await ctx.reply(
      "Запуск: /game100_start — в теме «Խաղեր» может любой участник; иначе только администратор. Либо в личном чате с ботом (админ клуба).",
    );
  });

  async function requireAdminGroup(ctx: Context): Promise<boolean> {
    const uid = ctx.from?.id;
    const chatId = ctx.chat?.id;
    if (uid == null || chatId == null) return false;
    const ok = await isUserAdminOfChat(ctx.telegram, String(chatId), uid);
    if (!ok) await ctx.reply("Только для админов группы.").catch(() => {});
    return ok;
  }

  async function startJanSingle(ctx: Context): Promise<void> {
    if (!(await isAllowedGameChatAsync(ctx, env, prisma))) return;
    const chat = ctx.chat!;
    const gameChatStr = String(chat.id);
    if (gameThreadIdForChat(gameChatStr, env) == null) {
      if (!(await requireAdminGroup(ctx))) return;
    }
    const sk = gameSessionKey(chat.id, env);
    if (anyBlockingGame(sk, chat.id)) {
      await ctx.reply("Уже идёт игра.");
      return;
    }
    if (env.janMode !== "single") {
      await ctx.reply("Режим серии или гонки запускается из личного чата с ботом: /jan_start");
      return;
    }
    const cd = assertCooldown(env, sk);
    if (cd) {
      await ctx.reply(cd);
      return;
    }
    await ctx.reply("⏳ Нейросеть готовит вопрос…");
    const janCfg = await loadGameCfgSlice();
    const gen = await llmGenerateJanQuiz(aiKeys, gameGen(janCfg), gameBeh(janCfg), gameDiff(janCfg));
    if (!gen.ok) {
      await ctx.reply(gen.error);
      return;
    }
    const threadId = gameThreadIdForChat(gameChatStr, env) ?? threadIdFromContext(ctx) ?? 0;
    const { labels, correct } = shuffleOptions(gen.pack.options, gen.pack.correctIndex);
    const gameId = randomBytes(4).toString("hex");
    const keyboard = {
      inline_keyboard: labels.map((label, i) => [
        { text: `${i + 1}. ${label.slice(0, 60)}`, callback_data: `jq_${gameId}_${i}` },
      ]),
    };
    janById.set(gameId, {
      chatId: chat.id,
      threadId,
      correctIndex: correct,
      winnerId: null,
      rewardDrams: env.janSingleDrams,
      flow: "single",
      sk,
    });
    janSessionActive.set(sk, gameId);
    setTimeout(() => {
      if (!janById.has(gameId)) return;
      janById.delete(gameId);
      janSessionActive.delete(sk);
      void ctx.telegram.sendMessage(chat.id, "⏱ Джан снят по времени.", postThreadOptsForChat(gameChatStr, env)).catch(() => {});
    }, JAN_QUIZ_TTL_MS);

    await ctx.telegram
      .sendMessage(chat.id, `🧠 Джан-Квиз\n\n${gen.pack.question}`, { ...postThreadOptsForChat(gameChatStr, env), reply_markup: keyboard })
      .catch((e) => {
        console.error(e);
        janById.delete(gameId);
        janSessionActive.delete(sk);
      });
  }

  for (const cmd of ["gamejan", "djan_quiz"]) {
    bot.command(cmd, async (ctx) => {
      await startJanSingle(ctx);
    });
  }

  bot.command("gamehang", async (ctx) => {
    if (ctx.chat?.type === "private") return;
    if (!(await isTrackedChatAsync(ctx.chat?.id, env, prisma))) return;
    await ctx.reply(
      "Поле чудес: /gamehang_start — в теме «Խաղեր» может любой участник, в остальном чате — администратор; либо из личного чата с ботом (админ клуба).",
    );
  });
  bot.command("pole_chudes", async (ctx) => {
    if (ctx.chat?.type === "private") return;
    if (!(await isTrackedChatAsync(ctx.chat?.id, env, prisma))) return;
    await ctx.reply(
      "То же, что /gamehang: /gamehang_start в теме «Խաղեր» или от администратора, или из лички бота (админ клуба).",
    );
  });

  // ——— Текст в группе: мульти «100» и виселица ———
  bot.use(async (ctx, next) => {
    const msg = ctx.message;
    if (!msg || !("text" in msg) || typeof msg.text !== "string") return next();
    if (msg.text.startsWith("/")) return next();
    const chat = ctx.chat;
    const from = ctx.from;
    if (!chat || chat.type === "private" || !from || from.is_bot) return next();
    if (!(await isTrackedChatAsync(chat.id, env, prisma))) return next();
    const expectedGameTid = gameThreadIdForChat(String(chat.id), env);
    if (expectedGameTid != null) {
      const tid = "message_thread_id" in msg ? msg.message_thread_id : undefined;
      if (tid !== expectedGameTid) return next();
    }

    const chatIdStr = String(chat.id);
    const sk = gameSessionKey(chat.id, env);
    const text = msg.text.trim();
    if (!text) return next();

    const multi = multi100ByTargetChat.get(chatIdStr);
    if (multi) {
      if (!isSingleWordGameMessage(text)) return next();
      const replyOpts = {
        ...postThreadOptsForChat(chatIdStr, env),
        reply_parameters: { message_id: msg.message_id },
      };
      if (!canTakeAlternateTurn(multi.lastProcessedUserId, from.id)) {
        await ctx.telegram
          .sendMessage(
            chat.id,
            "Сейчас ждём ход другого игрока: подряд засчитывается только одно ваше сообщение.",
            replyOpts,
          )
          .catch(() => {});
        return;
      }

      const idx = findMatchingAnswerIndex(text, multi.answers);
      if (idx < 0) {
        multi.lastProcessedUserId = from.id;
        await ctx.telegram.sendMessage(chat.id, "❌ Такого ответа нет среди загаданных пяти.", replyOpts).catch(() => {});
        return;
      }
      if (multi.revealed[idx]) {
        multi.lastProcessedUserId = from.id;
        await ctx.telegram.sendMessage(chat.id, `Строка ${idx + 1} уже открыта другим игроком.`, replyOpts).catch(() => {});
        return;
      }

      multi.lastProcessedUserId = from.id;
      multi.revealed[idx] = true;
      const pts = multi.rankPoints[idx] ?? 0;
      multi.totalScores.set(from.id, (multi.totalScores.get(from.id) ?? 0) + pts);

      await ctx.telegram
        .sendMessage(
          chat.id,
          `✅ Попал! Строка ${idx + 1} — «${multi.answers[idx]}». +${pts} игровых очков (раунд ${multi.currentRound}/${multi.totalRounds}).`,
          replyOpts,
        )
        .catch(() => {});

      try {
        await ctx.telegram.editMessageText(chat.id, multi.boardMessageId, undefined, formatMulti100Board(multi));
      } catch (e) {
        console.error("multi100 edit:", e);
      }

      await maybeAdvanceMulti100Round(ctx, chatIdStr, multi);
      return;
    }

    const hang = hangmanBySession.get(sk);
    if (hang) {
      if (!isSingleWordGameMessage(text)) return next();
      const h = hang;
      const w = h.word;
      const guessRaw = text.toLowerCase().replace(/ё/g, "е");
      const guess = guessRaw.replace(/[^а-я]/g, "");

      async function onWordSolved(solver: TelegramUserLike): Promise<void> {
        if (h.mode === "per_word") {
          hangmanBySession.delete(sk);
          lastGameEndedAt.set(sk, Date.now());
          const g = await grantGameDrams(ctx.telegram, prisma, env, h.chatId, h.chatType, solver, h.perWordDrams);
          await ctx.telegram
            .sendMessage(h.chatId, `🏆 @${solver.username ?? "игрок"} угадал слово!\n${g.line}`, hangmanThreadOpts(h))
            .catch(() => {});
          return;
        }
        if (h.mode === "marathon") {
          h.marathonSolves.set(solver.id, (h.marathonSolves.get(solver.id) ?? 0) + 1);
          if (h.marathonWordIndex >= h.marathonTotalWords) {
            hangmanBySession.delete(sk);
            lastGameEndedAt.set(sk, Date.now());
            const lines: string[] = [];
            for (const [uid, cnt] of h.marathonSolves) {
              if (cnt <= 0) continue;
              try {
                const m = await ctx.telegram.getChatMember(h.chatId, uid);
                const dr = cnt * h.marathonDramsPerSolved;
                const g = await grantGameDrams(ctx.telegram, prisma, env, h.chatId, h.chatType, m.user, dr);
                lines.push(`@${m.user.username ?? String(uid)}: ${cnt} слов → ${g.line}`);
              } catch (e) {
                console.error(e);
              }
            }
            await ctx.telegram
              .sendMessage(h.chatId, `🏁 Марафон виселицы (${h.marathonTotalWords} слов).\n${lines.join("\n") || "—"}`, hangmanThreadOpts(h))
              .catch(() => {});
            return;
          }
          h.marathonWordIndex += 1;
          const hmCfg = await loadGameCfgSlice();
          const gen = await llmGenerateHangmanWord(aiKeys, gameGen(hmCfg), gameBeh(hmCfg), gameDiff(hmCfg));
          if (!gen.ok) {
            hangmanBySession.delete(sk);
            await ctx.telegram.sendMessage(h.chatId, `Игра остановлена: ${gen.error}`, hangmanThreadOpts(h)).catch(() => {});
            return;
          }
          h.word = gen.word;
          h.hint = gen.hint;
          h.guessed = new Set();
          h.wrong = 0;
          h.lastGuessUserId = null;
          try {
            await ctx.telegram.editMessageText(h.chatId, h.boardMessageId, undefined, formatHangmanBoard(h));
          } catch (e) {
            console.error(e);
          }
          await ctx.telegram
            .sendMessage(h.chatId, `Следующее слово (${h.marathonWordIndex}/${h.marathonTotalWords}).`, hangmanThreadOpts(h))
            .catch(() => {});
          return;
        }
        if (h.mode === "race") {
          const prev = h.racePoints.get(solver.id) ?? 0;
          const next = prev + h.raceWordPoints;
          h.racePoints.set(solver.id, next);
          if (next >= h.raceTarget) {
            hangmanBySession.delete(sk);
            lastGameEndedAt.set(sk, Date.now());
            const g = await grantGameDrams(ctx.telegram, prisma, env, h.chatId, h.chatType, solver, h.raceWinnerDrams);
            await ctx.telegram
              .sendMessage(
                h.chatId,
                `🏆 Гонка: @${solver.username ?? "игрок"} первым набрал ${h.raceTarget} очков!\n${g.line}`,
                hangmanThreadOpts(h),
              )
              .catch(() => {});
            return;
          }
          const hrCfg = await loadGameCfgSlice();
          const gen = await llmGenerateHangmanWord(aiKeys, gameGen(hrCfg), gameBeh(hrCfg), gameDiff(hrCfg));
          if (!gen.ok) {
            hangmanBySession.delete(sk);
            await ctx.telegram.sendMessage(h.chatId, `Игра остановлена: ${gen.error}`, hangmanThreadOpts(h)).catch(() => {});
            return;
          }
          h.word = gen.word;
          h.hint = gen.hint;
          h.guessed = new Set();
          h.wrong = 0;
          h.lastGuessUserId = null;
          try {
            await ctx.telegram.editMessageText(h.chatId, h.boardMessageId, undefined, formatHangmanBoard(h));
          } catch (e) {
            console.error(e);
          }
        }
      }

      const hangReplyOpts = {
        ...hangmanThreadOpts(h),
        reply_parameters: { message_id: msg.message_id },
      };

      async function requireHangmanTurn(): Promise<boolean> {
        const uid = from!.id;
        if (!canTakeAlternateTurn(h.lastGuessUserId, uid)) {
          await ctx.telegram
            .sendMessage(
              h.chatId,
              "Сейчас ждём ход другого игрока: подряд — только одна попытка.",
              hangReplyOpts,
            )
            .catch(() => {});
          return false;
        }
        return true;
      }

      if (guess.length >= 3 && guess === w) {
        if (!(await requireHangmanTurn())) return;
        for (const ch of w) h.guessed.add(ch);
        try {
          await ctx.telegram.editMessageText(h.chatId, h.boardMessageId, undefined, formatHangmanBoard(h));
        } catch (e) {
          console.error(e);
        }
        await onWordSolved(from);
        return;
      }

      if (guess.length >= 3) {
        if (!(await requireHangmanTurn())) return;
        h.lastGuessUserId = from.id;
        await ctx.telegram.sendMessage(chat.id, "❌ Это не то слово.", hangReplyOpts).catch(() => {});
        return;
      }

      if (guess.length !== 1) return next();

      if (h.guessed.has(guess)) {
        if (!(await requireHangmanTurn())) return;
        h.lastGuessUserId = from.id;
        await ctx.telegram.sendMessage(chat.id, "Эта буква уже открыта.", hangReplyOpts).catch(() => {});
        return;
      }

      if (!(await requireHangmanTurn())) return;

      if (w.includes(guess)) h.guessed.add(guess);
      else h.wrong += 1;
      h.lastGuessUserId = from.id;

      try {
        await ctx.telegram.editMessageText(h.chatId, h.boardMessageId, undefined, formatHangmanBoard(h));
      } catch (e) {
        console.error(e);
      }

      const won = [...w].every((c) => h.guessed.has(c));
      if (won) {
        await onWordSolved(from);
        return;
      }

      if (h.wrong >= HANGMAN_MAX_WRONG) {
        hangmanBySession.delete(sk);
        lastGameEndedAt.set(sk, Date.now());
        await ctx.telegram
          .sendMessage(h.chatId, `💀 Лимит ошибок. Было загадано: ${w}`, hangmanThreadOpts(h))
          .catch(() => {});
      }
      return;
    }

    return next();
  });
}
