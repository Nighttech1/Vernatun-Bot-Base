/**
 * Проверка реальной генерации игр через LLM (3 запроса: 100, виселица, Джан).
 * Требует .env с POLZA_API_KEY или OPENAI_API_KEY (как у основного бота).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { parseGameLlmDifficulty } from "../src/games/gameLlmDifficulty.js";
import {
  llmGenerateHangmanWord,
  llmGenerateHundredToOne,
  llmGenerateJanQuiz,
} from "../src/games/llmTopicGames.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, "..", "..", ".env");
loadEnv({ path: envPath });

const openaiApiKey = process.env.OPENAI_API_KEY?.trim() ?? "";
const polzaApiKey = process.env.POLZA_API_KEY?.trim() ?? "";
const difficulty = parseGameLlmDifficulty(process.env.GAME_LLM_DIFFICULTY);

async function main() {
  if (!openaiApiKey && !polzaApiKey) {
    console.error("FAIL: нужен OPENAI_API_KEY или POLZA_API_KEY в .env");
    process.exit(1);
  }
  const keys = { openaiApiKey, polzaApiKey };

  const h = await llmGenerateHundredToOne(keys, null, null, difficulty);
  if (!h.ok) {
    console.error("FAIL hundred:", h.error);
    process.exit(1);
  }
  console.log(`OK hundred: ${JSON.stringify(h.pack.question).slice(0, 120)}… answers[0]=${h.pack.answers[0]}`);

  const g = await llmGenerateHangmanWord(keys, null, null, difficulty);
  if (!g.ok) {
    console.error("FAIL hangman:", g.error);
    process.exit(1);
  }
  console.log(`OK hangman: word_len=${g.word.length} hint=${JSON.stringify(g.hint).slice(0, 80)}`);

  const j = await llmGenerateJanQuiz(keys, null, null, difficulty);
  if (!j.ok) {
    console.error("FAIL jan:", j.error);
    process.exit(1);
  }
  console.log(`OK jan: ${JSON.stringify(j.pack.question).slice(0, 120)}… correctIndex=${j.pack.correctIndex}`);

  console.log(`game-llm-selftest: OK (difficulty=${difficulty}, проверены 3 отдельных вызова API)`);
  process.exit(0);
}

void main();
