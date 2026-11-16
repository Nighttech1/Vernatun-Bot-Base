/**
 * Самопроверка ключей LLM (запуск на VPS: npm run ai:selftest).
 * Подхватывает корневой `.env` рядом с папкой `bot` (как у основного приложения).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { pingAi } from "../src/aiPing.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, "..", "..", ".env");
loadEnv({ path: envPath });

const openaiApiKey = process.env.OPENAI_API_KEY?.trim() ?? "";
const polzaApiKey = process.env.POLZA_API_KEY?.trim() ?? "";

async function main() {
  const r = await pingAi({ openaiApiKey, polzaApiKey });
  if (r.ok) {
    console.log(`OK provider=${r.provider} sample=${JSON.stringify(r.sample)}`);
    process.exit(0);
  }
  console.error(`FAIL provider=${r.provider} ${r.error}`);
  process.exit(1);
}

void main();
