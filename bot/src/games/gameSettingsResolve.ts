import type { GameLlmDifficulty } from "./gameLlmDifficulty.js";
import { parseGameLlmDifficulty } from "./gameLlmDifficulty.js";
import type { BroadcastTarget } from "../content/targetChat.js";
import { resolveBroadcastChatId } from "../content/targetChat.js";
import type { EnvShape } from "../env.js";

/** Поля content_config, влияющие на игры (узкий select). */
export type GameConfigSlice = {
  gamesRouteTestOnly: boolean;
  gameLlmGenerationPromptOverride: string | null;
  gameLlmBehaviorPromptOverride: string | null;
  gameLlmDifficultyOverride: string | null;
} | null;

export function effectiveGameGenerationPrompt(
  envVal: string | null,
  dbOverride: string | null | undefined,
): string | null {
  const o = typeof dbOverride === "string" ? dbOverride.trim() : "";
  if (o.length > 0) return o.length > 6000 ? o.slice(0, 6000) : o;
  return envVal;
}

export function effectiveGameBehaviorPrompt(
  envVal: string | null,
  dbOverride: string | null | undefined,
): string | null {
  const o = typeof dbOverride === "string" ? dbOverride.trim() : "";
  if (o.length > 0) return o.length > 4000 ? o.slice(0, 4000) : o;
  return envVal;
}

/** Если в БД пусто — уровень из .env; иначе парсим значение из БД. */
export function effectiveGameLlmDifficulty(
  envDifficulty: GameLlmDifficulty,
  dbOverride: string | null | undefined,
): GameLlmDifficulty {
  const raw = dbOverride?.trim();
  if (!raw) return envDifficulty;
  return parseGameLlmDifficulty(raw);
}

export function resolveGameBroadcastTarget(env: EnvShape, cfg: GameConfigSlice): BroadcastTarget | null {
  if (env.nodeEnv === "production" && cfg?.gamesRouteTestOnly) {
    return {
      chatId: env.testChatId,
      label: "тестовый чат (игры: режим «только тест» в боте)",
    };
  }
  return resolveBroadcastChatId(env);
}

export function gameDifficultyDescriptionForHelp(
  env: EnvShape,
  cfg: GameConfigSlice,
): string {
  const eff = effectiveGameLlmDifficulty(env.gameLlmDifficulty, cfg?.gameLlmDifficultyOverride);
  const fromDb = Boolean(cfg?.gameLlmDifficultyOverride?.trim());
  const src = fromDb
    ? "сохранено командой /game_difficulty в боте"
    : "берётся из настроек на сервере (параметр сложности игр для нейросети)";
  return `Сложность заданий для нейросети: «${eff}». Откуда берётся значение: ${src}.`;
}
