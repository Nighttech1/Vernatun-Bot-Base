import type { CheckinUser } from "./usersCsv.js";
import {
  displayNameForCheckinUser,
  listCheckinUsers,
  sortCheckinUsersNewestFirst,
} from "./usersCsv.js";

const MAX_MESSAGE = 3900;

function formatUserLine(index: number, u: CheckinUser): string {
  const name = displayNameForCheckinUser(u);
  const un = u.username.trim() ? `@${u.username.replace(/^@/, "")}` : "без @username";
  return `${index}. ${name} · id <code>${u.userId}</code> · ${un}`;
}

/** Сообщения для Картеля: база «семьи» (чекин /start), не участники чата. Новые сверху. */
export async function buildFamilyCheckinBaseMessages(): Promise<string[]> {
  const users = await listCheckinUsers();
  const header =
    `👥 <b>База семьи для рассылки анонсов</b>\n\n` +
    `Всего отметились: <b>${users.length}</b>\n\n` +
    `<i>Это не общая база участников клубного чата — только те, кто нажал «Вступить в семью» или прошёл чекин /start.</i>\n` +
    `<i>Сверху — новые, снизу — раньше всех.</i>\n`;

  if (users.length === 0) {
    return [`${header}\nПока никого нет.`];
  }

  const sorted = sortCheckinUsersNewestFirst(users);
  const lines = sorted.map((u, i) => formatUserLine(i + 1, u));

  const out: string[] = [];
  let chunk = `${header}\n`;
  for (const line of lines) {
    const next = chunk ? `${chunk}\n${line}` : line;
    if (next.length > MAX_MESSAGE && chunk.trim().length > header.length) {
      out.push(chunk.trimEnd());
      chunk = `${line}`;
    } else {
      chunk = next;
    }
  }
  if (chunk.trim()) out.push(chunk.trimEnd());

  const total = out.length;
  if (total > 1) {
    out[0] = `${out[0]}\n\n— часть 1 из ${total} —`;
    for (let i = 1; i < out.length; i++) {
      out[i] = `— часть ${i + 1} из ${total} —\n\n${out[i]}`;
    }
  }

  return out;
}
