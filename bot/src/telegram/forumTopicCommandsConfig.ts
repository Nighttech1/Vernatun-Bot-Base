import fs from "node:fs";
import path from "node:path";

export type ForumTopicCommandsConfig = {
  /** Ключ — нормализованное название темы из Telegram; значение — команды без /. */
  topics: Map<string, Set<string>>;
};

const WS = /\s+/;

export function normalizeTopicTitle(s: string): string {
  return s.trim().replace(WS, " ").toLowerCase();
}

/**
 * Формат файла (UTF-8):
 * - Строки, начинающиеся с # — комментарии.
 * - Строка [Название темы в Telegram] — начало секции (как в списке тем форума).
 * - Остальные строки секции — имена команд через пробел или запятую; можно с / или без.
 * - Пустые секции игнорируются.
 */
export function parseForumTopicCommandsFile(content: string): ForumTopicCommandsConfig {
  const topics = new Map<string, Set<string>>();
  let currentKey: string | null = null;

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const section = trimmed.match(/^\[(.+)]$/);
    if (section) {
      currentKey = normalizeTopicTitle(section[1] ?? "");
      if (!currentKey) {
        currentKey = null;
        continue;
      }
      if (!topics.has(currentKey)) topics.set(currentKey, new Set());
      continue;
    }

    if (!currentKey) continue;

    const parts = trimmed.split(/[\s,]+/).filter(Boolean);
    const set = topics.get(currentKey)!;
    for (const p of parts) {
      const cmd = p.replace(/^\//, "").toLowerCase();
      if (cmd) set.add(cmd);
    }
  }

  return { topics };
}

export function forumTopicGateShouldApply(cfg: ForumTopicCommandsConfig): boolean {
  for (const s of cfg.topics.values()) {
    if (s.size > 0) return true;
  }
  return false;
}

export function loadForumTopicCommandsFromDisk(absPath: string): ForumTopicCommandsConfig | null {
  try {
    const raw = fs.readFileSync(absPath, "utf8");
    return parseForumTopicCommandsFile(raw);
  } catch {
    return null;
  }
}

export function loadForumTopicCommandsRelMtime(absPath: string): {
  cfg: ForumTopicCommandsConfig | null;
  mtimeMs: number | null;
} {
  try {
    const st = fs.statSync(absPath);
    const cfg = parseForumTopicCommandsFile(fs.readFileSync(absPath, "utf8"));
    return { cfg, mtimeMs: st.mtimeMs };
  } catch {
    return { cfg: null, mtimeMs: null };
  }
}

/** Разрешённые команды для названия темы; null — тема не описана в файле. */
export function allowedCommandsForTopicTitle(
  cfg: ForumTopicCommandsConfig,
  topicTitle: string,
): Set<string> | null {
  const k = normalizeTopicTitle(topicTitle);
  if (!k) return null;
  return cfg.topics.has(k) ? cfg.topics.get(k)! : null;
}

export function resolveForumTopicCommandsPath(botRootDir: string, envPathRaw: string | null): string {
  if (envPathRaw && envPathRaw.length > 0) {
    if (path.isAbsolute(envPathRaw)) return envPathRaw;
    return path.join(botRootDir, envPathRaw);
  }
  return path.join(botRootDir, "forum-topic-commands.txt");
}
