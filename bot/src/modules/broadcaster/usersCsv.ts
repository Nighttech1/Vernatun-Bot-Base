import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readCsvFile, type CsvRow } from "../shared/csvIO.js";
import { resolveUsersCsvPath, USERS_CSV_HEADERS } from "./paths.js";

async function ensureDataDir(filePath: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
}

// The deployed bot has one writer process. Serialize each configured file's
// read-modify-write transaction, not just its final rename.
const fileMutations = new Map<string, Promise<void>>();
function mutateUsersFile<T>(operation: (filePath: string) => Promise<T>): Promise<T> {
  const filePath = path.resolve(resolveUsersCsvPath());
  const previous = fileMutations.get(filePath) ?? Promise.resolve();
  const result = previous.then(() => operation(filePath));
  const tail = result.then(() => {}, () => {});
  fileMutations.set(filePath, tail);
  void tail.then(() => { if (fileMutations.get(filePath) === tail) fileMutations.delete(filePath); });
  return result;
}

/** Replace atomically; a rejected replacement must leave the last good file. */
async function replaceUsersCsv(filePath: string, rows: CsvRow[]): Promise<void> {
  const staging = `${filePath}.${randomUUID()}.pending`;
  let mode = 0o640;
  try { mode = (await fs.stat(filePath)).mode & 0o777; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  try {
    const cell = (value: string) => /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    const lines = [USERS_CSV_HEADERS.join(","), ...rows.map(row => USERS_CSV_HEADERS.map(header => cell(row[header] ?? "")).join(","))];
    await fs.writeFile(staging, `${lines.join("\n")}\n`, { flag: "wx", mode });
    await fs.rename(staging, filePath);
  } finally {
    await fs.unlink(staging).catch(() => {});
  }
}

async function ensureUsersFile(filePath: string): Promise<void> {
  await ensureDataDir(filePath);
  try { await fs.access(filePath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await replaceUsersCsv(filePath, []);
  }
}

async function readUsersRows(filePath: string): Promise<CsvRow[]> {
  const { headers, rows } = await readCsvFile(filePath);
  if (headers.length !== USERS_CSV_HEADERS.length ||
      headers.some((header, index) => header !== USERS_CSV_HEADERS[index])) {
    throw new Error("Invalid family registration CSV header; existing data preserved");
  }
  return rows;
}

export type CheckinUser = {
  userId: number;
  username: string;
  firstName: string;
  /** ISO из users.csv; пусто у старых записей. */
  joinedDate: string;
};

export function displayNameForCheckinUser(u: CheckinUser): string {
  if (u.firstName.trim()) return u.firstName.trim();
  if (u.username.trim()) return u.username.startsWith("@") ? u.username : `@${u.username}`;
  return "друг";
}

/** Обращение в рассылке приглашений: @username, иначе имя. */
export function inviteMentionForCheckinUser(u: CheckinUser): string {
  const un = u.username.trim().replace(/^@/, "");
  if (un) return `@${un}`;
  if (u.firstName.trim()) return u.firstName.trim();
  return "друг";
}

/** Новые сверху (свежий joined_date), без даты — внизу. */
export function sortCheckinUsersNewestFirst(users: CheckinUser[]): CheckinUser[] {
  return [...users].sort((a, b) => {
    const ta = Date.parse(a.joinedDate);
    const tb = Date.parse(b.joinedDate);
    const aOk = Number.isFinite(ta);
    const bOk = Number.isFinite(tb);
    if (aOk && bOk) return tb - ta;
    if (aOk && !bOk) return -1;
    if (!aOk && bOk) return 1;
    return b.userId - a.userId;
  });
}

export async function ensureUsersCsv(): Promise<void> {
  await mutateUsersFile(ensureUsersFile);
}

function rowToCheckinUser(r: CsvRow): CheckinUser | null {
  const raw = (r.user_id ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const userId = parseInt(raw, 10);
  if (userId <= 0) return null;
  return {
    userId,
    username: (r.username ?? "").trim(),
    firstName: (r.first_name ?? "").trim(),
    joinedDate: (r.joined_date ?? "").trim(),
  };
}

export async function countCheckinUsers(): Promise<number> {
  await ensureUsersCsv();
  const rows = await readUsersRows(resolveUsersCsvPath());
  return rows.filter((r) => /^\d+$/.test(r.user_id ?? "")).length;
}

export async function listCheckinUserIds(): Promise<number[]> {
  const users = await listCheckinUsers();
  return users.map((u) => u.userId);
}

export async function listCheckinUsers(): Promise<CheckinUser[]> {
  await ensureUsersCsv();
  const rows = await readUsersRows(resolveUsersCsvPath());
  const out: CheckinUser[] = [];
  for (const r of rows) {
    const u = rowToCheckinUser(r);
    if (u) out.push(u);
  }
  return out;
}

/** Оставить в users.csv только указанные id (база рассылки «семья», не чат). */
export async function purgeCheckinUsersExcept(keepUserIds: Iterable<number>): Promise<{
  kept: CheckinUser[];
  removed: CheckinUser[];
}> {
  const keep = new Set(keepUserIds);
  return mutateUsersFile(async filePath => {
    await ensureUsersFile(filePath);
    const rows = await readUsersRows(filePath);
    const keptRows: CsvRow[] = [];
    const removed: CheckinUser[] = [];

    for (const r of rows) {
      const u = rowToCheckinUser(r);
      if (!u) continue;
      if (keep.has(u.userId)) {
        keptRows.push(r);
      } else {
        removed.push(u);
      }
    }

    await replaceUsersCsv(filePath, keptRows);
    const kept = keptRows
      .map((r) => rowToCheckinUser(r))
      .filter((u): u is CheckinUser => u != null);

    if (removed.length) {
      console.log(
        `[broadcaster] purge checkin base: removed ${removed.length}, kept ${kept.length}`,
      );
    }
    return { kept, removed };
  });
}

/** Добавить пользователя в users.csv, если его ещё нет. Возвращает true если запись новая. */
export async function upsertCheckinUser(
  userId: number,
  info: { username?: string; firstName?: string },
): Promise<boolean> {
  return mutateUsersFile(async filePath => {
    await ensureUsersFile(filePath);
    const rows = await readUsersRows(filePath);
    const idStr = String(userId);
    if (rows.some((r) => (r.user_id ?? "").trim() === idStr)) {
      return false;
    }
    const row: CsvRow = {
      user_id: idStr,
      username: info.username ? info.username.replace(/^@/, "").replace(/[\r\n]+/g, " ") : "",
      first_name: info.firstName?.trim().replace(/[\r\n]+/g, " ") ?? "",
      joined_date: new Date().toISOString(),
    };
    rows.push(row);
    await replaceUsersCsv(filePath, rows);
    console.log(
      `[broadcaster] Новый чекин: user_id=${idStr} name=${row.first_name || row.username || "—"}`,
    );
    return true;
  });
}
