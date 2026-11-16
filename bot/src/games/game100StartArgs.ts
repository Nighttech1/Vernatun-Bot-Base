import type { GameLlmDifficulty } from "./gameLlmDifficulty.js";

export type ParsedGame100Start = {
  rounds: number;
  winnerDrams: number;
  /** Если задано в команде — все раунды серии с этой сложностью; иначе берётся из общих настроек. */
  sessionDifficulty: GameLlmDifficulty | null;
};

const VERY_HARD_AM = "վազեք տղերք";

/** Снимает с строки команды /game100_start имя бота после @, если Telegram подставил его. */
function stripBotSuffix(line: string, botUsername: string | undefined): string {
  if (!botUsername) return line;
  const u = botUsername.replace(/^@/, "");
  const re = new RegExp(`^/game100_start@${u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`, "i");
  return line.replace(re, "/game100_start ");
}

/**
 * Разбор текста команды: числа раундов и приза, опционально сложность армянскими словами
 * (հեշտ, նորմալ, դժվար, фраза «վազեք տղերք»).
 */
export function parseGame100StartCommandLine(
  fullText: string,
  defaults: { rounds: number; winnerDrams: number },
  botUsername?: string,
): ParsedGame100Start {
  const normalized = stripBotSuffix(fullText.trim(), botUsername);
  const afterCmd = normalized.replace(/^\/game100_start\s*/i, "").trim();
  if (!afterCmd) {
    return { rounds: defaults.rounds, winnerDrams: defaults.winnerDrams, sessionDifficulty: null };
  }

  let work = afterCmd.replace(/\s+/g, " ").trim();

  let sessionDifficulty: GameLlmDifficulty | null = null;

  if (work.includes(VERY_HARD_AM)) {
    sessionDifficulty = "very_hard";
    work = work.split(VERY_HARD_AM).join(" ").replace(/\s+/g, " ").trim();
  }

  const singleArm: [string, GameLlmDifficulty][] = [
    ["հեշտ", "easy"],
    ["նորմալ", "normal"],
    ["դժվար", "hard"],
  ];
  for (const [word, diff] of singleArm) {
    if (sessionDifficulty === "very_hard") break;
    if (work.includes(word)) {
      sessionDifficulty = diff;
      work = work.split(word).join(" ").replace(/\s+/g, " ").trim();
      break;
    }
  }

  const parts = work.split(/\s+/).filter(Boolean);
  const nums: number[] = [];
  for (const p of parts) {
    if (/^\d+$/.test(p)) nums.push(parseInt(p, 10));
  }

  let rounds = defaults.rounds;
  let winnerDrams = defaults.winnerDrams;
  if (nums.length >= 1) rounds = Math.max(1, nums[0]!);
  if (nums.length >= 2) winnerDrams = Math.max(0, nums[1]!);

  return { rounds, winnerDrams, sessionDifficulty };
}
