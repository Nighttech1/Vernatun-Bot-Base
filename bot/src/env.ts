import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { parseGameLlmDifficulty } from "./games/gameLlmDifficulty.js";
import type { BroadcastChatMode } from "./content/targetChat.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** `.env` в корне репозитория (на уровень выше папки `bot`). */
const envPath = path.resolve(__dirname, "..", "..", ".env");
loadEnv({ path: envPath });

function req(name: string): string {
  const v = process.env[name];
  if (v == null || String(v).trim() === "") {
    throw new Error(`Отсутствует переменная окружения ${name} (файл ${envPath})`);
  }
  return String(v).trim();
}

/** Необязательная строка из .env (пусто → null). */
function optTrim(name: string): string | null {
  const v = process.env[name]?.trim();
  return v ? v : null;
}

function optPositiveInt(name: string): number | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
    throw new Error(
      `Переменная ${name} должна быть положительным целым числом (Telegram user id), файл ${envPath}`,
    );
  }
  return n;
}

function optNonNegIntWithDefault(name: string, def: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    throw new Error(
      `Переменная ${name} должна быть неотрицательным целым числом (файл ${envPath})`,
    );
  }
  return n;
}

function parseFiveCommaInts(name: string, fallback: readonly [number, number, number, number, number]): number[] {
  const raw = process.env[name]?.trim();
  if (!raw) return [...fallback];
  const parts = raw.split(",").map((s) => Number(String(s).trim()));
  if (parts.length !== 5 || parts.some((n) => !Number.isFinite(n) || !Number.isInteger(n) || n < 0)) {
    throw new Error(`${name}: нужно 5 целых неотрицательных чисел через запятую (файл ${envPath})`);
  }
  return parts;
}

export type HangmanScoringMode = "per_word" | "marathon" | "race";
export type JanMode = "single" | "series" | "race";

function parseHangmanMode(raw: string | undefined): HangmanScoringMode {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v || v === "per_word" || v === "perword") return "per_word";
  if (v === "marathon") return "marathon";
  if (v === "race") return "race";
  throw new Error(
    `HANGMAN_SCORING_MODE: ожидается per_word | marathon | race (файл ${envPath})`,
  );
}

function parseJanMode(raw: string | undefined): JanMode {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v || v === "single") return "single";
  if (v === "series") return "series";
  if (v === "race") return "race";
  throw new Error(`JAN_MODE: ожидается single | series | race (файл ${envPath})`);
}

function parseBroadcastChatMode(raw: string | undefined): BroadcastChatMode {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "main" || v === "основной") return "main";
  if (v === "test" || v === "тест") return "test";
  if (v === "both" || v === "оба" || v === "два") return "both";
  if (!v || v === "auto" || v === "авто") return "auto";
  throw new Error(
    `BROADCAST_CHAT_MODE: ожидается auto | main | test | both (или по-русски авто, основной, тест, оба). Файл ${envPath}`,
  );
}

/** Доп. чаты для подписи званий (через запятую), без влияния на остальную логику бота. */
function parseCommaChatIds(raw: string | undefined): string[] {
  if (raw == null || String(raw).trim() === "") return [];
  return String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Telegram user id для «Картеля» из .env (через запятую); дополняет список из БД (/cartel_set). */
function parseCommaTelegramUserIds(raw: string | undefined): number[] {
  if (raw == null || String(raw).trim() === "") return [];
  const out: number[] = [];
  for (const s of String(raw).split(",")) {
    const t = s.trim();
    if (!t) continue;
    const n = Number(t);
    if (Number.isSafeInteger(n) && n > 0) out.push(n);
  }
  return [...new Set(out)];
}

/** FORUM_TOPIC_COMMAND_GATE в .env: только 0 или 1 (начальное значение при первом seed). */
function optZeroOne(name: string, defaultVal: 0 | 1): 0 | 1 {
  const v = process.env[name]?.trim();
  if (v === "1") return 1;
  if (v === "0" || v === "") return 0;
  return defaultVal;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  /**
   * Куда слать викторины, автопосты, карточки: auto | main | test | both.
   * В auto при NODE_ENV≠production и заданном MAIN_CHAT_ID — дублирование в тест и основной; в production — только основной.
   */
  broadcastChatMode: parseBroadcastChatMode(process.env.BROADCAST_CHAT_MODE),
  botToken: req("BOT_TOKEN"),
  telegramProxyUrl: optTrim("TELEGRAM_PROXY_URL"),
  testChatId: req("TEST_CHAT_ID"),
  /** Основной чат; пока опционально — заполните до выхода в production. */
  mainChatId: process.env.MAIN_CHAT_ID?.trim() || "",
  /** Канал для публикации после префлайта (модули 1–2). Пример: -1001234567890 или @channel_username */
  telegramChannelId: optTrim("TELEGRAM_CHANNEL_ID"),
  /**
   * Дополнительные chat_id (через запятую), где бот выставляет подпись звания при /sync_rank_titles и т.п.
   * Нужны для «рабочих» групп вроде վարչակազմ, если они не совпадают с TEST/MAIN. На приём сообщений не влияет.
   * Пример: RANK_TITLE_SYNC_CHAT_IDS=-1001234567890
   */
  rankTitleSyncExtraChatIds: parseCommaChatIds(process.env.RANK_TITLE_SYNC_CHAT_IDS),
  /** Участники «Картеля» по .env (через запятую); плюс список в БД от /cartel_set. */
  cartelTelegramUserIdsFromEnv: parseCommaTelegramUserIds(process.env.CARTEL_TELEGRAM_USER_IDS),
  /**
   * Модуль 3 (рассылка/чекин): явные admin id через запятую.
   * Если пусто — доступ у создателя, CARTEL_TELEGRAM_USER_IDS и списка из /cartel_set.
   * Пример: BROADCASTER_ADMIN_IDS=2013508134
   */
  broadcasterAdminIds: parseCommaTelegramUserIds(process.env.BROADCASTER_ADMIN_IDS),
  databaseUrl: req("DATABASE_URL"),
  polzaApiKey: process.env.POLZA_API_KEY?.trim() || "",
  openaiApiKey: process.env.OPENAI_API_KEY?.trim() || "",
  /**
   * Модель для текстовых ответов (чат): Polza — google/gemini-3.1-flash-lite (по умолчанию).
   * Пусто — встроенные умолчания в коде.
   */
  llmChatModel: optTrim("LLM_CHAT_MODEL"),
  /**
   * Модель для картинок: Polza Media API — например google/gemini-2.5-flash-image; OpenAI Images — dall-e-3.
   * Пусто — умолчания (Nano Banana при Polza, dall-e-3 при одном OpenAI).
   */
  llmImageModel: optTrim("LLM_IMAGE_MODEL"),
  /**
   * Если задан — черновики постов сначала уходят в личку этому пользователю; публикация в группу — фраза «в атаку».
   * Обычно ваш числовой Telegram ID (узнать у @userinfobot и т.п.).
   */
  contentModerationTelegramUserId: optPositiveInt("CONTENT_MODERATION_TELEGRAM_USER_ID"),
  /**
   * Создатель бота: единственный, кто может /cartel_set (список «Картель»).
   * Если не задан — для этой команды используется CONTENT_MODERATION_TELEGRAM_USER_ID (если он задан).
   */
  botCreatorTelegramUserId: optPositiveInt("BOT_CREATOR_TELEGRAM_USER_ID"),
  /**
   * true — не вызывать setChatMemberTag / setChatAdministratorCustomTitle (ч.12), если нет прав бота или для отладки.
   * В .env: DISABLE_CUSTOM_RANK_TITLES=1 или true.
   */
  disableCustomRankTitles: ["1", "true", "yes"].includes(
    (process.env.DISABLE_CUSTOM_RANK_TITLES ?? "").trim().toLowerCase(),
  ),
  /**
   * Один прогон при старте: выставить подписи званий во всех настроенных чатах (TEST, MAIN, RANK_TITLE_SYNC_CHAT_IDS).
   * После успешного обновления строку из .env уберите, иначе синхронизация будет при каждом перезапуске.
   */
  syncRankTitlesAfterStart: ["1", "true", "yes"].includes(
    (process.env.SYNC_RANK_TITLES_AFTER_START ?? "").trim().toLowerCase(),
  ),
  /**
   * Опционально: ID ветки форума — игры только в этой ветке (общий fallback для обоих чатов).
   * Без значения — весь тестовый/основной чат (без привязки к темам).
   */
  gameThreadId: optPositiveInt("GAME_THREAD_ID"),
  /** Ветка «Խաղեր» в основном чате (если задана — перекрывает GAME_THREAD_ID для основного). */
  mainGameThreadId: optPositiveInt("MAIN_GAME_THREAD_ID"),
  /** Ветка игр в тестовом чате (если задана — перекрывает GAME_THREAD_ID для теста). */
  testGameThreadId: optPositiveInt("TEST_GAME_THREAD_ID"),
  /** Драм за победу / за строку в «100 к 1» — см. GAME_100_REWARD_PER_LINE. */
  gameRewardDrams: optNonNegIntWithDefault("GAME_REWARD_AMOUNT", 50),
  /** Пауза между запусками игр в одном чате (мс). 0 — без паузы (можно задать в .env, если нужна). */
  gameCooldownBetweenMs: optNonNegIntWithDefault("GAME_COOLDOWN_BETWEEN_MS", 0),
  /** Подсказка в «100 к 1», если долго нет угадываний (мс). */
  gameHintTimeoutMs: optNonNegIntWithDefault("GAME_HINT_TIMEOUT_MS", 120_000),
  /** true — начислять драм за каждую открытую строку в «100 к 1»; иначе один раз победителю в конце. */
  game100RewardPerLine: ["1", "true", "yes"].includes(
    (process.env.GAME_100_REWARD_PER_LINE ?? "").trim().toLowerCase(),
  ),
  /** Опционально: стиль генерации вопросов для игр (ИИ). */
  promptGenerationQuestion: (process.env.PROMPT_GENERATION_QUESTION ?? "").trim() || null,
  /** Опционально: стиль реплик бота в играх. */
  promptBotBehavior: (process.env.PROMPT_BOT_BEHAVIOR ?? "").trim() || null,
  /**
   * Сложность вопросов/заданий для ИИ-игр: easy | normal | hard (или 1/2/3).
   * Влияет на «100 к 1», виселицу и Джан-квиз.
   */
  gameLlmDifficulty: parseGameLlmDifficulty(process.env.GAME_LLM_DIFFICULTY),

  /** «100 к 1»: раундов по умолчанию (в ЛС можно указать в команде). */
  game100DefaultRounds: optNonNegIntWithDefault("GAME100_DEFAULT_ROUNDS", 3),
  /** «100 к 1»: драмы победителю серии (макс. игровых очков за все раунды). */
  game100WinnerDrams: optNonNegIntWithDefault("GAME100_WINNER_DRAMS", 100),
  /** Пять чисел через запятую — игровые очки за 1…5 место в раунде. */
  game100RankPoints: parseFiveCommaInts("GAME100_RANK_POINTS", [100, 80, 60, 40, 20]),

  /**
   * Виселица: `per_word` — одно слово, драмы сразу; `marathon` — N слов подряд, в конце драмы × угаданные;
   * `race` — игровые очки за слово, гонка до цели, победителю драмы.
   */
  hangmanScoringMode: parseHangmanMode(process.env.HANGMAN_SCORING_MODE),
  hangmanDramsPerWord: optNonNegIntWithDefault("HANGMAN_DRAMS_PER_WORD", 10),
  hangmanMarathonWords: optNonNegIntWithDefault("HANGMAN_MARATHON_WORDS", 5),
  hangmanMarathonDramsPerSolved: optNonNegIntWithDefault("HANGMAN_MARATHON_DRAMS_PER_SOLVED", 15),
  hangmanRaceWordPoints: optNonNegIntWithDefault("HANGMAN_RACE_WORD_POINTS", 50),
  hangmanRaceTarget: optNonNegIntWithDefault("HANGMAN_RACE_TARGET", 200),
  hangmanRaceWinnerDrams: optNonNegIntWithDefault("HANGMAN_RACE_WINNER_DRAMS", 100),

  /** Джан: `single` — один вопрос в группе; `series` — серия из ЛС; `race` — гонка очков до цели. */
  janMode: parseJanMode(process.env.JAN_MODE),
  janSingleDrams: optNonNegIntWithDefault("JAN_SINGLE_DRAMS", 50),
  janSeriesRounds: optNonNegIntWithDefault("JAN_SERIES_ROUNDS", 5),
  janSeriesPointsPerWin: optNonNegIntWithDefault("JAN_SERIES_POINTS_PER_WIN", 10),
  janSeriesWinnerDrams: optNonNegIntWithDefault("JAN_SERIES_WINNER_DRAMS", 100),
  janRaceTarget: optNonNegIntWithDefault("JAN_RACE_TARGET", 50),
  janRacePointsPerWin: optNonNegIntWithDefault("JAN_RACE_POINTS_PER_WIN", 10),
  janRaceWinnerDrams: optNonNegIntWithDefault("JAN_RACE_WINNER_DRAMS", 100),

  /**
   * Путь к файлу маршрутизации команд по темам форума (относительно папки `bot/` или абсолютный).
   * По умолчанию: `bot/forum-topic-commands.txt`. Пустой/отсутствующий файл — фильтр по темам отключён (ответы всё равно идут в ту же тему).
   */
  forumTopicCommandsFile: optTrim("FORUM_TOPIC_COMMANDS_FILE"),
  /**
   * FORUM_TOPIC_COMMAND_GATE: 0 | 1 — начальное значение «строгого» режима при **первом** `db:seed` (создание content_config).
   * Потом переключатель в PostgreSQL + кнопка «Только заданные темы» в личке у Картеля. 0 = строгий режим выкл; 1 = вкл при первом seed.
   */
  forumTopicCommandGateEnv: optZeroOne("FORUM_TOPIC_COMMAND_GATE", 0),
  /**
   * Web App Google Таблицы с активной встречей для кнопки «📋 Анонс» (/draft_post без текста).
   * Пусто — встроенный URL проекта; задайте свой при смене деплоя Apps Script.
   */
  announceSheetWebAppUrl:
    optTrim("ANNOUNCE_SHEET_WEB_APP_URL") ??
    "https://script.google.com/macros/s/AKfycbyiM_x1AFHf2DLiMTl3On-XvIm0xUwgpwmZVUhyIWfPdp0aJ4qiJX07DDeC4makVESA/exec",
};

if (!env.polzaApiKey && !env.openaiApiKey) {
  throw new Error(
    "Нужен хотя бы один ключ: POLZA_API_KEY или OPENAI_API_KEY (файл .env в корне репозитория).",
  );
}

export type EnvShape = typeof env;
