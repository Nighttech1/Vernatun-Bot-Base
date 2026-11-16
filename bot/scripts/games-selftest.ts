/**
 * Локальные проверки модуля чат-игр (без Telegram и без сети).
 */
import assert from "node:assert/strict";
import { canTakeAlternateTurn } from "../src/games/alternateTurn.js";
import {
  gameLlmDifficultySystemAppend,
  parseGameLlmDifficulty,
} from "../src/games/gameLlmDifficulty.js";
import { parseGame100StartCommandLine } from "../src/games/game100StartArgs.js";
import {
  effectiveGameGenerationPrompt,
  effectiveGameLlmDifficulty,
  resolveGameBroadcastTarget,
} from "../src/games/gameSettingsResolve.js";
import type { EnvShape } from "../src/env.js";
import { isSingleWordGameMessage } from "../src/games/gameMessageRules.js";
import { findMatchingAnswerIndex, fuzzyMatchesGuess, normalizeAnswerGuess } from "../src/games/fuzzyAnswer.js";

function testFuzzy(): void {
  assert.equal(normalizeAnswerGuess("  Ёлка  "), "елка");
  assert.ok(fuzzyMatchesGuess("хлеб", "хлеб"));
  assert.ok(fuzzyMatchesGuess("хлеба", "хлеб"));
  const answers = ["лаваш", "сыр", "вино", "фрукты", "друзья"];
  assert.equal(findMatchingAnswerIndex("лаваш", answers), 0);
  assert.equal(findMatchingAnswerIndex("ЛАВАШ!!!", answers), 0);
  assert.equal(findMatchingAnswerIndex("совсем другое", answers), -1);
}

function testSingleWord(): void {
  assert.ok(isSingleWordGameMessage("лаваш"));
  assert.ok(isSingleWordGameMessage("  а  "));
  assert.ok(!isSingleWordGameMessage("два слова"));
  assert.ok(!isSingleWordGameMessage("Ну че народ погнали"));
  assert.ok(!isSingleWordGameMessage("a b c"));
  assert.ok(!isSingleWordGameMessage(""));
  assert.ok(!isSingleWordGameMessage("   "));
  // Невидимый «склейщик» между буквами — после нормализации всё ещё одно слово (допустимо).
  assert.ok(isSingleWordGameMessage("ла\u200Bваш"));
  // Невидимый символ между словами не должен прятать второе слово.
  assert.ok(!isSingleWordGameMessage("два\u200B слова"));
}

function testGameSettingsResolve(): void {
  assert.equal(effectiveGameGenerationPrompt("env-base", null), "env-base");
  assert.equal(effectiveGameGenerationPrompt("env-base", "  only-db  "), "only-db");
  assert.equal(effectiveGameLlmDifficulty(parseGameLlmDifficulty(undefined), "hard"), "hard");
  assert.equal(effectiveGameLlmDifficulty(parseGameLlmDifficulty("easy"), null), "easy");

  const prodEnv = {
    nodeEnv: "production",
    testChatId: "-1001",
    mainChatId: "-1002",
  } as unknown as EnvShape;
  const slice = {
    gamesRouteTestOnly: true,
    gameLlmGenerationPromptOverride: null,
    gameLlmBehaviorPromptOverride: null,
    gameLlmDifficultyOverride: null,
  } as const;
  assert.equal(resolveGameBroadcastTarget(prodEnv, slice)?.chatId, "-1001");
  assert.equal(
    resolveGameBroadcastTarget(prodEnv, { ...slice, gamesRouteTestOnly: false })?.chatId,
    "-1002",
  );
}

function testGameLlmDifficulty(): void {
  assert.equal(parseGameLlmDifficulty(undefined), "normal");
  assert.equal(parseGameLlmDifficulty(""), "normal");
  assert.equal(parseGameLlmDifficulty("hard"), "hard");
  assert.equal(parseGameLlmDifficulty("3"), "hard");
  assert.equal(parseGameLlmDifficulty("лёгко"), "easy");
  assert.equal(parseGameLlmDifficulty("very_hard"), "very_hard");
  assert.equal(parseGameLlmDifficulty("4"), "very_hard");
  for (const d of ["easy", "normal", "hard", "very_hard"] as const) {
    const s = gameLlmDifficultySystemAppend(d);
    assert.ok(s.length > 20);
    assert.ok(s.includes("УРОВЕНЬ"));
  }
  assert.throws(() => parseGameLlmDifficulty("banana"));
}

function testGame100StartArgs(): void {
  const def = { rounds: 3, winnerDrams: 50 };
  let p = parseGame100StartCommandLine("/game100_start", def);
  assert.equal(p.rounds, 3);
  assert.equal(p.winnerDrams, 50);
  assert.equal(p.sessionDifficulty, null);

  p = parseGame100StartCommandLine("/game100_start 7 200", def);
  assert.equal(p.rounds, 7);
  assert.equal(p.winnerDrams, 200);
  assert.equal(p.sessionDifficulty, null);

  p = parseGame100StartCommandLine("/game100_start հեշտ", def);
  assert.equal(p.sessionDifficulty, "easy");
  assert.equal(p.rounds, 3);

  p = parseGame100StartCommandLine("/game100_start 10 նորմալ", def);
  assert.equal(p.rounds, 10);
  assert.equal(p.sessionDifficulty, "normal");

  p = parseGame100StartCommandLine("/game100_start 2 0 վազեք տղերք", def);
  assert.equal(p.rounds, 2);
  assert.equal(p.winnerDrams, 0);
  assert.equal(p.sessionDifficulty, "very_hard");

  p = parseGame100StartCommandLine("/game100_start@SomeBot 5 100 դժվար", def, "SomeBot");
  assert.equal(p.rounds, 5);
  assert.equal(p.winnerDrams, 100);
  assert.equal(p.sessionDifficulty, "hard");
}

function testAlternateTurn(): void {
  let last: number | null = null;
  assert.ok(canTakeAlternateTurn(last, 1));
  last = 1;
  assert.ok(!canTakeAlternateTurn(last, 1));
  assert.ok(canTakeAlternateTurn(last, 2));
  last = 2;
  assert.ok(canTakeAlternateTurn(last, 1));
  last = 1;
  assert.ok(!canTakeAlternateTurn(last, 1));
}

void (async function main() {
  testFuzzy();
  testSingleWord();
  testGameLlmDifficulty();
  testGame100StartArgs();
  testGameSettingsResolve();
  testAlternateTurn();
  console.log("games-selftest: OK (fuzzy + single word + difficulty + game100 args + routing + alternate turn)");
  process.exit(0);
})();
