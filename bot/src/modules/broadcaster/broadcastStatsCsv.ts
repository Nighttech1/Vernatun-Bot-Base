import fs from "node:fs/promises";
import path from "node:path";
import { readCsvFile, writeCsv, type CsvRow } from "../shared/csvIO.js";
import { BROADCAST_STATS_HEADERS, resolveBroadcastStatsCsvPath } from "./paths.js";

/**
 * Одновременные ответы на опрос раньше читали файл вместе и последний затирал остальных.
 * Из-за этого «приду» с ночи пропадали к утру. Пишем по очереди и сразу в журнал.
 */
let statsWriteChain: Promise<unknown> = Promise.resolve();

function withStatsLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = statsWriteChain.then(fn, fn);
  statsWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function resolveStatsJournalPath(): string {
  const o = process.env.BROADCASTER_STATS_JOURNAL?.trim();
  if (o) return o;
  return resolveBroadcastStatsCsvPath().replace(/\.csv$/i, "") + ".journal.jsonl";
}

async function ensureDataDir(filePath: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
}

function csvFlagTrue(v: string | undefined): boolean {
  return v === "1" || v === "true";
}

export async function ensureBroadcastStatsCsv(): Promise<void> {
  const filePath = resolveBroadcastStatsCsvPath();
  await ensureDataDir(filePath);
  try {
    await fs.access(filePath);
  } catch {
    await writeCsv(filePath, [...BROADCAST_STATS_HEADERS], []);
    return;
  }
  const { headers, rows } = await readCsvFile(filePath);
  const needed = [...BROADCAST_STATS_HEADERS];
  const missing = needed.filter((h) => !headers.includes(h));
  if (missing.length === 0 && headers.length === needed.length) return;
  await writeCsv(filePath, needed, rows);
}

export type BroadcastResponse = "yes" | "no";

export type BroadcastResponseRow = {
  broadcastId: string;
  userId: number;
  response: BroadcastResponse;
  respondedAt: string;
  confirmationSent: boolean;
  paymentPromptSent: boolean;
  paymentConfirmed: boolean;
};

export type RecordBroadcastResponseOpts = {
  confirmationSent?: boolean;
  paymentPromptSent?: boolean;
  paymentConfirmed?: boolean;
};

function responseToCsvRow(row: BroadcastResponseRow): CsvRow {
  return {
    broadcast_id: row.broadcastId,
    user_id: String(row.userId),
    response: row.response,
    responded_at: row.respondedAt,
    confirmation_sent: row.confirmationSent ? "1" : "0",
    payment_prompt_sent: row.paymentPromptSent ? "1" : "0",
    payment_confirmed: row.paymentConfirmed ? "1" : "0",
  };
}

function parseTime(iso: string): number | null {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

/** Один человек на одну рассылку. Новый ответ заменяет старый, оплата «приду» не слетает. */
export function mergeBroadcastResponseRows(rows: BroadcastResponseRow[]): BroadcastResponseRow[] {
  const byKey = new Map<string, BroadcastResponseRow>();
  for (const row of rows) {
    const key = `${row.broadcastId}:${row.userId}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, row);
      continue;
    }
    const prevT = parseTime(prev.respondedAt);
    const nextT = parseTime(row.respondedAt);
    const nextIsNewer = nextT != null && (prevT == null || nextT >= prevT);
    const chosen = nextIsNewer ? row : prev;
    const other = nextIsNewer ? prev : row;
    const paymentConfirmed =
      chosen.response === "yes" && (chosen.paymentConfirmed || other.paymentConfirmed);
    byKey.set(key, { ...chosen, paymentConfirmed });
  }
  return [...byKey.values()];
}

async function readJournalRows(): Promise<BroadcastResponseRow[]> {
  try {
    const raw = await fs.readFile(resolveStatsJournalPath(), "utf8");
    const out: BroadcastResponseRow[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as BroadcastResponseRow;
        if (
          parsed &&
          typeof parsed.broadcastId === "string" &&
          parsed.broadcastId &&
          typeof parsed.userId === "number" &&
          (parsed.response === "yes" || parsed.response === "no")
        ) {
          out.push(parsed);
        }
      } catch {
        /* битая строка журнала не сбрасывает остальные */
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function appendJournalRow(row: BroadcastResponseRow): Promise<void> {
  const p = resolveStatsJournalPath();
  await ensureDataDir(p);
  await fs.appendFile(p, `${JSON.stringify(row)}\n`, "utf8");
}

async function readMergedResponseRows(): Promise<BroadcastResponseRow[]> {
  await ensureBroadcastStatsCsv();
  const { rows } = await readCsvFile(resolveBroadcastStatsCsvPath());
  const fromCsv = rows.map(rowToResponse).filter((r): r is BroadcastResponseRow => r != null);
  const fromJournal = await readJournalRows();
  return mergeBroadcastResponseRows([...fromCsv, ...fromJournal]);
}

async function writeMergedCsv(rows: BroadcastResponseRow[]): Promise<void> {
  await writeCsv(
    resolveBroadcastStatsCsvPath(),
    [...BROADCAST_STATS_HEADERS],
    rows.map(responseToCsvRow),
  );
}

function rowToResponse(r: CsvRow): BroadcastResponseRow | null {
  const uid = (r.user_id ?? "").trim();
  const bid = (r.broadcast_id ?? "").trim();
  if (!/^\d+$/.test(uid) || !bid) return null;
  const resp = r.response === "yes" || r.response === "no" ? r.response : null;
  if (!resp) return null;
  return {
    broadcastId: bid,
    userId: parseInt(uid, 10),
    response: resp,
    respondedAt: r.responded_at ?? "",
    confirmationSent: csvFlagTrue(r.confirmation_sent),
    paymentPromptSent: csvFlagTrue(r.payment_prompt_sent),
    paymentConfirmed: csvFlagTrue(r.payment_confirmed),
  };
}

export async function getBroadcastResponse(
  broadcastId: string,
  userId: number,
): Promise<BroadcastResponseRow | null> {
  return withStatsLock(async () => {
    const rows = await readMergedResponseRows();
    return rows.find((r) => r.broadcastId === broadcastId && r.userId === userId) ?? null;
  });
}

/**
 * Записать или обновить ответ.
 * confirmationSent — финальное «ждём тебя» уже отправлено.
 * paymentPromptSent / paymentConfirmed — для встреч с оплатой.
 */
export async function recordBroadcastResponse(
  broadcastId: string,
  userId: number,
  response: BroadcastResponse,
  opts?: RecordBroadcastResponseOpts,
): Promise<{ isFirstAnswer: boolean }> {
  return withStatsLock(async () => {
    const existing = await readMergedResponseRows();
    const prev = existing.find((r) => r.broadcastId === broadcastId && r.userId === userId) ?? null;
    const isFirstAnswer = prev == null;
    const now = new Date().toISOString();
    const confirmationSent = opts?.confirmationSent ?? (prev ? prev.confirmationSent : false);
    const paymentPromptSent = opts?.paymentPromptSent ?? (prev ? prev.paymentPromptSent : false);
    let paymentConfirmed = opts?.paymentConfirmed ?? (prev ? prev.paymentConfirmed : false);
    /** Оплата «липкая»: повторный ответ «приду» не сбрасывает уже отмеченную оплату. */
    if (response === "yes" && prev?.paymentConfirmed) {
      paymentConfirmed = true;
    }
    if (response === "no") {
      paymentConfirmed = false;
    }

    const next: BroadcastResponseRow = {
      broadcastId,
      userId,
      response,
      respondedAt: now,
      confirmationSent,
      paymentPromptSent,
      paymentConfirmed,
    };
    await appendJournalRow(next);
    const merged = mergeBroadcastResponseRows([...existing, next]);
    await writeMergedCsv(merged);
    return { isFirstAnswer };
  });
}

export function countResponsesForBroadcast(
  rows: CsvRow[],
  broadcastId: string,
): { yes: number; no: number } {
  let yes = 0;
  let no = 0;
  for (const r of rows) {
    if ((r.broadcast_id ?? "") !== broadcastId) continue;
    if (r.response === "yes") yes++;
    else if (r.response === "no") no++;
  }
  return { yes, no };
}

export async function countYesForBroadcast(broadcastId: string): Promise<number> {
  const stats = await getPollStatsForBroadcast(broadcastId);
  return stats.yes;
}

export async function listYesUserIdsForBroadcast(broadcastId: string): Promise<number[]> {
  const rows = await listRespondersForBroadcast(broadcastId, "yes");
  return rows.map((r) => r.userId);
}

export async function listNoUserIdsForBroadcast(broadcastId: string): Promise<number[]> {
  const rows = await listRespondersForBroadcast(broadcastId, "no");
  return rows.map((r) => r.userId);
}

function toResponder(row: BroadcastResponseRow): { userId: number; respondedAt: string } {
  return { userId: row.userId, respondedAt: row.respondedAt };
}

/** Ответы yes/no с временем (для сортировки в статистике). */
export async function listRespondersForBroadcast(
  broadcastId: string,
  response: BroadcastResponse,
): Promise<Array<{ userId: number; respondedAt: string }>> {
  return withStatsLock(async () => {
    const rows = await readMergedResponseRows();
    return rows.filter((r) => r.broadcastId === broadcastId && r.response === response).map(toResponder);
  });
}

/** «Приду», ещё без подтверждения оплаты. */
export async function listYesUnpaidRespondersForBroadcast(
  broadcastId: string,
): Promise<Array<{ userId: number; respondedAt: string }>> {
  return withStatsLock(async () => {
    const rows = await readMergedResponseRows();
    return rows
      .filter((r) => r.broadcastId === broadcastId && r.response === "yes" && !r.paymentConfirmed)
      .map(toResponder);
  });
}

/** «Приду» и нажали «Готово!» (оплата отмечена). */
export async function listPaidRespondersForBroadcast(
  broadcastId: string,
): Promise<Array<{ userId: number; respondedAt: string }>> {
  return withStatsLock(async () => {
    const rows = await readMergedResponseRows();
    return rows
      .filter((r) => r.broadcastId === broadcastId && r.response === "yes" && r.paymentConfirmed)
      .map(toResponder);
  });
}

/** Все сохранённые ответы этой и прошлых записей — журнал не даёт снова потерять «приду». */
export async function listAllBroadcastResponseRows(): Promise<BroadcastResponseRow[]> {
  return withStatsLock(() => readMergedResponseRows());
}

export async function getPollStatsForBroadcast(
  broadcastId: string,
): Promise<{ yes: number; no: number; answered: number; paid: number; yesUnpaid: number }> {
  return withStatsLock(async () => {
    const rows = await readMergedResponseRows();
    let yes = 0;
    let no = 0;
    let paid = 0;
    for (const r of rows) {
      if (r.broadcastId !== broadcastId) continue;
      if (r.response === "yes") {
        yes++;
        if (r.paymentConfirmed) paid++;
      } else if (r.response === "no") no++;
    }
    return { yes, no, answered: yes + no, paid, yesUnpaid: Math.max(0, yes - paid) };
  });
}
