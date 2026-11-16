/**
 * Синхронизирует DATABASE_URL в корневом .env бота с vernatoon-db/.env (Postgres в Docker).
 * Запуск на VPS из папки bot: node scripts/sync-database-url.mjs
 * Пароль в консоль не выводит.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const botRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(botRoot, "..");
const dbEnvCandidates = [
  path.join(repoRoot, "vernatoon-db", ".env"),
  path.join(repoRoot, "Vernatun bot", "vernatoon-db", ".env"),
];
const dbEnvPath = dbEnvCandidates.find((p) => fs.existsSync(p));
const botEnvPath = path.join(repoRoot, ".env");

function parseEnv(text) {
  const o = {};
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    o[k] = v;
  }
  return o;
}

if (!dbEnvPath) {
  console.error("Не найден vernatoon-db/.env ни в одном из путей:", dbEnvCandidates.join(", "));
  process.exit(1);
}
if (!fs.existsSync(botEnvPath)) {
  console.error("Нет файла:", botEnvPath);
  process.exit(1);
}

const db = parseEnv(fs.readFileSync(dbEnvPath, "utf8"));
const user = db.POSTGRES_USER;
const pass = db.POSTGRES_PASSWORD;
const database = db.POSTGRES_DB;
if (!user || pass === undefined || !database) {
  console.error("В vernatoon-db/.env нужны POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB");
  process.exit(1);
}

const encU = encodeURIComponent(user);
const encP = encodeURIComponent(pass);
const databaseUrl = `postgresql://${encU}:${encP}@127.0.0.1:5432/${database}`;

let botEnvText = fs.readFileSync(botEnvPath, "utf8");
if (/^DATABASE_URL=/m.test(botEnvText)) {
  botEnvText = botEnvText.replace(/^DATABASE_URL=.*$/m, `DATABASE_URL=${databaseUrl}`);
} else {
  botEnvText = botEnvText.trimEnd() + `\nDATABASE_URL=${databaseUrl}\n`;
}
fs.writeFileSync(botEnvPath, botEnvText, "utf8");
console.log("DATABASE_URL обновлён из vernatoon-db/.env (значение не показано).");
