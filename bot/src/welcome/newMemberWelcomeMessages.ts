import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function stripBom(s: string): string {
  if (s.charCodeAt(0) === 0xfeff) return s.slice(1);
  return s;
}

/**
 * Фразы из `bot/welcome/new_member_welcome_messages` (строки вида `* "текст"`).
 * Случайная фраза + упоминание новичка — если нет своего HTML в БД.
 */
export function loadNewMemberWelcomePhrases(): string[] {
  // Both src/welcome and dist/welcome are two levels below bot/.
  const botRoot = path.resolve(__dirname, "..", "..");
  const cwd = process.cwd();
  const candidates = [
    path.join(botRoot, "welcome", "new_member_welcome_messages"),
    path.join(cwd, "welcome", "new_member_welcome_messages"),
  ];
  for (const p of candidates) {
    try {
      const raw = stripBom(fs.readFileSync(p, "utf8"));
      const out: string[] = [];
      for (const line of raw.split(/\r?\n/)) {
        const m = line.match(/^\s*\*\s*"(.*)"\s*$/);
        if (m?.[1] != null) out.push(m[1].replace(/\\"/g, '"').trim());
      }
      if (out.length > 0) return [...new Set(out)];
    } catch {
      /* try next */
    }
  }
  return [];
}
