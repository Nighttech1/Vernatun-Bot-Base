import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const STUB_TEXT =
  "Барев! Я бот клуба «Вернатун». Добавьте текст приветствия в файл «Start message about bot» в корне проекта.";

function stripBom(s: string): string {
  if (s.charCodeAt(0) === 0xfeff) return s.slice(1);
  return s;
}

function tryReadFile(absPath: string): string | null {
  try {
    const t = stripBom(fs.readFileSync(absPath, "utf8")).trim();
    return t.length > 0 ? t : null;
  } catch {
    return null;
  }
}

/**
 * Кандидаты: копия внутри `bot/welcome/` (попадает в архив деплоя), корень репозитория, каталог над cwd.
 */
function welcomeFileCandidates(): string[] {
  const botRoot = path.resolve(__dirname, "..");
  const repoRoot = path.resolve(__dirname, "..", "..");
  const cwd = process.cwd();
  return [
    path.join(botRoot, "welcome", "start-message-about-bot.txt"),
    path.join(repoRoot, "Start message about bot"),
    path.join(path.resolve(cwd, ".."), "Start message about bot"),
    path.join(cwd, "Start message about bot"),
  ];
}

let lastLoadedPath: string | null = null;

/**
 * Текст из файла «Start message about bot» (корень репозитория) или копии в `bot/welcome/` — при добавлении бота в группу.
 */
export function loadBotAddedToChatWelcome(): string {
  for (const p of welcomeFileCandidates()) {
    const t = tryReadFile(p);
    if (t) {
      lastLoadedPath = p;
      return t;
    }
  }
  lastLoadedPath = null;
  return STUB_TEXT;
}

export function isWelcomeStubText(text: string): boolean {
  return text === STUB_TEXT;
}

/** Один раз при старте: в лог видно, взят ли реальный файл или заглушка. */
export function logWelcomeFileStatusAtStartup(): void {
  const text = loadBotAddedToChatWelcome();
  if (isWelcomeStubText(text)) {
    console.warn(
      "[welcome] Отправляется заглушка: не найден непустой файл приветствия. Проверьте «Start message about bot» в корне репозитория или bot/welcome/start-message-about-bot.txt (деплой копирует его автоматически).",
    );
    return;
  }
  console.log(
    `[welcome] Текст приветствия загружен (${text.length} символов) из: ${lastLoadedPath ?? "?"}`,
  );
}
