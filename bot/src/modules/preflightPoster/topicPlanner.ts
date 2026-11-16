import fs from "node:fs/promises";
import path from "node:path";
import { createHmac, randomUUID } from "node:crypto";
import { SUBSCRIPTION_QUEUE_ROOT } from "./subscriptionPhoto.js";

export type TopicContextRow = { rowNumber: number; date: string; time: string; place: string; topic: string; note?: string };
export type TopicCandidate = { date: string; topic: string };
type PlannedRow = TopicCandidate & { time: string; place: string; note: string };
export type TopicPlannerOptions = {
  url?: string; secret?: string; queueRoot?: string; timeoutMs?: number; pollMs?: number;
  today?: string; fetchImpl?: typeof fetch;
};

export function isIsoTopicDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function moscowToday(): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const get = (kind: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === kind)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function topicScheduleDates(end: string, today = moscowToday()): string[] {
  if (!isIsoTopicDate(end) || !isIsoTopicDate(today) || end < today) throw new Error("Укажите конечную дату не раньше сегодняшнего дня: ГГГГ-ММ-ДД.");
  const start = today > "2026-11-10" ? today : "2026-11-10";
  const saturdayAnchor = Date.parse("2026-11-14T00:00:00Z");
  const dates: string[] = [];
  for (let day = Date.parse(`${start}T00:00:00Z`); day <= Date.parse(`${end}T00:00:00Z`); day += 86_400_000) {
    const date = new Date(day);
    if (date.getUTCDay() === 2 || (date.getUTCDay() === 6 && day >= saturdayAnchor && (day - saturdayAnchor) % (14 * 86_400_000) === 0)) dates.push(date.toISOString().slice(0, 10));
    if (dates.length > 60) throw new Error("За один раз можно подготовить не больше 60 встреч. Укажите более близкую дату.");
  }
  return dates;
}

export function isValidMeetingTopic(value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && value.length <= 100 && !/[\r\n]/.test(value) &&
    value.split(/\s+/).length >= 3 && value.split(/\s+/).length <= 4 && /[А-Яа-яЁё]/.test(value) && !/^\s*=/.test(value);
}

function topicKey(value: string): string {
  return value.toLocaleLowerCase("ru-RU").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]/gu, "");
}

function shortDate(iso: string): string { return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`; }

/** Signed calls target the configured Apps Script only; no Google OAuth is inherited from Codex. */
export async function callTopicWriter(payloadData: object, options: TopicPlannerOptions = {}): Promise<Record<string, unknown>> {
  const configuredUrl = options.url ?? process.env.VERNATUN_TOPICS_WRITE_URL;
  const secret = options.secret ?? process.env.VERNATUN_TOPICS_WRITE_SECRET;
  let url: URL;
  try { url = new URL(configuredUrl ?? ""); } catch { throw new Error("Запись тем в Google Таблицу ещё не настроена."); }
  if (url.protocol !== "https:" || url.hostname !== "script.google.com" || !/^\/macros\/s\/[^/]+\/exec$/.test(url.pathname) || url.username || url.password || url.search || url.hash || !secret || secret.length < 32) {
    throw new Error("Запись тем в Google Таблицу ещё не настроена.");
  }
  const timestamp = Date.now(), requestId = randomUUID(), payload = JSON.stringify(payloadData);
  const signature = createHmac("sha256", secret).update(`${timestamp}\n${requestId}\n${payload}`).digest("hex");
  let result: unknown;
  try {
    const response = await (options.fetchImpl ?? fetch)(url, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: 1, timestamp, requestId, payload, signature }), signal: AbortSignal.timeout(45_000) });
    const body = await response.text();
    if (!response.ok || body.length > 2_000_000) throw new Error("response");
    result = JSON.parse(body);
  } catch { throw new Error("Не удалось подтвердить ответ Google Таблицы. Проверьте её перед повтором команды; анонс не публиковался."); }
  if (result == null || typeof result !== "object" || !("ok" in result)) throw new Error("Google Таблица вернула неподходящий ответ.");
  const record = result as Record<string, unknown>;
  if (record.ok !== true) {
    const reason = record.error === "conflict" ? "Данные изменились или дата неоднозначна. Сначала проверьте строку в таблице."
      : record.error === "unauthorized" ? "Google Таблица не приняла подпись записи. Нужна проверка серверной настройки."
      : record.error === "busy" ? "Таблица сейчас занята. Повторите команду позже."
      : "Не удалось подтвердить выполнение команды таблицей. Проверьте строки перед повтором.";
    throw new Error(reason);
  }
  return record;
}

export async function readTopicContext(options: TopicPlannerOptions = {}): Promise<TopicContextRow[]> {
  const result = await callTopicWriter({ action: "read_context" }, options);
  if (result.action !== "read_context" || !Array.isArray(result.rows) || result.rows.length > 2000) throw new Error("Не удалось прочитать контекст тем из таблицы.");
  const rows = result.rows as TopicContextRow[];
  if (rows.some(row => !row || !Number.isInteger(row.rowNumber) || row.rowNumber < 3 || !isIsoTopicDate(row.date) ||
      typeof row.time !== "string" || row.time.length > 100 || typeof row.place !== "string" || row.place.length > 1000 || typeof row.topic !== "string" || row.topic.length > 1000 ||
      (row.note !== undefined && (typeof row.note !== "string" || row.note.length > 8000)))) throw new Error("Некорректные строки в ответе таблицы.");
  return rows;
}

export async function requestMeetingTopics(dates: string[], recentTopics: string[], options: TopicPlannerOptions = {}): Promise<TopicCandidate[]> {
  if (dates.length < 1 || dates.length > 60 || dates.some(date => !isIsoTopicDate(date)) || new Set(dates).size !== dates.length) throw new Error("Некорректные даты для генерации тем.");
  const configuredRoot = options.queueRoot ?? process.env.VERNATUN_ANNOUNCE_QUEUE_DIR ?? SUBSCRIPTION_QUEUE_ROOT;
  if (!path.isAbsolute(configuredRoot)) throw new Error("Генератор тем не настроен.");
  const root = path.resolve(configuredRoot), id = randomUUID();
  let queued = false, settled = false;
  try {
    const status = JSON.parse(await fs.readFile(path.join(root, "worker-status.json"), "utf8"));
    if (status.version !== 1 || status.ready !== true || !Number.isFinite(status.updatedAt) || Date.now() - status.updatedAt > 45_000 || status.updatedAt > Date.now() + 5000) throw new Error("status");
    const queue = path.join(root, "queue");
    if ((await fs.readdir(queue)).filter(name => name.endsWith(".json")).length >= 10) throw new Error("queue");
    const job = { version: 1, id, kind: "meeting-topics", createdAt: Date.now(), dates, recentTopics: recentTopics.slice(-100).map(topic => topic.slice(0, 500)) };
    const temporary = path.join(queue, `.${id}.tmp`);
    await fs.writeFile(temporary, JSON.stringify(job), { flag: "wx", mode: 0o660 });
    await fs.rename(temporary, path.join(queue, `${id}.json`));
    queued = true;
    const deadline = Date.now() + (options.timeoutMs ?? 180_000);
    while (Date.now() < deadline) {
      let result;
      try {
        const file = path.join(root, "results", `${id}.json`), stat = await fs.lstat(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 100_000) throw new Error("result");
        result = JSON.parse(await fs.readFile(file, "utf8"));
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (result) {
        settled = true;
        if (result.id !== id || result.version !== 1 || result.ok !== true || !Array.isArray(result.topics) || result.topics.length !== dates.length) throw new Error("result");
        const seen = new Set(recentTopics.map(topicKey));
        for (let index = 0; index < dates.length; index++) {
          const item = result.topics[index];
          if (item?.date !== dates[index] || !isValidMeetingTopic(item.topic) || seen.has(topicKey(item.topic))) throw new Error("result");
          seen.add(topicKey(item.topic));
        }
        return result.topics as TopicCandidate[];
      }
      await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 1500));
    }
    throw new Error("timeout");
  } catch { throw new Error("Генератор не подготовил подходящие темы. Платный API не использовался, таблица не менялась."); }
  finally {
    if (queued && !settled) await fs.writeFile(path.join(root, "queue", `${id}.cancel`), "cancelled", { mode: 0o660 }).catch(() => {});
  }
}

export async function fillMeetingTopics(end = "2026-12-31", options: TopicPlannerOptions = {}): Promise<{ written: number; skipped: number; rows: PlannedRow[] }> {
  const schedule = topicScheduleDates(end, options.today);
  const context = await readTopicContext(options);
  const occupied = new Set(context.map(row => row.date));
  const freeDates = schedule.filter(date => !occupied.has(date));
  if (!freeDates.length) return { written: 0, skipped: schedule.length, rows: [] };
  const venue = [...context].reverse().find(row => new Date(`${row.date}T00:00:00Z`).getUTCDay() === 2 && row.place.trim())?.place;
  if (freeDates.some(date => new Date(`${date}T00:00:00Z`).getUTCDay() === 2) && !venue) throw new Error("В таблице не найден адрес вторничных встреч. Сначала заполните адрес одной такой встречи.");
  // Read notes only from the signed sheet context, never from model output or
  // hardcoded fees. Select by actual date, not the physical order of rows.
  const noteTemplates = new Map<number, string>();
  for (const weekday of [2, 6]) {
    if (!freeDates.some(date => new Date(`${date}T00:00:00Z`).getUTCDay() === weekday)) continue;
    const source = context.filter(row => new Date(`${row.date}T00:00:00Z`).getUTCDay() === weekday && row.note?.trim())
      .sort((a, b) => b.date.localeCompare(a.date) || b.rowNumber - a.rowNumber)[0];
    if (!source?.note) throw new Error(`В таблице не найдено примечание для ${weekday === 2 ? "вторничных" : "субботних"} встреч. Заполните одну такую ячейку и обновите Apps Script перед повтором; темы ещё не генерировались.`);
    noteTemplates.set(weekday, source.note);
  }
  const recent = [...new Set(context.map(row => row.topic.trim()).filter(Boolean))].slice(-100);
  const candidates = await requestMeetingTopics(freeDates, recent, options);
  const rows = candidates.map(item => ({ ...item, time: new Date(`${item.date}T00:00:00Z`).getUTCDay() === 2 ? "20:00" : "15:00",
    place: new Date(`${item.date}T00:00:00Z`).getUTCDay() === 2 ? venue! : "", note: noteTemplates.get(new Date(`${item.date}T00:00:00Z`).getUTCDay())! }));
  const response = await callTopicWriter({ action: "fill_empty_rows", rows: rows.map(row => ({ ...row, date: shortDate(row.date) })) }, options);
  if (response.action !== "fill_empty_rows" || !Array.isArray(response.written) || !Array.isArray(response.skipped)) throw new Error("Не удалось подтвердить запись новых строк.");
  const readback = await readTopicContext(options);
  if (rows.some(row => !readback.some(saved => saved.date === row.date && saved.topic === row.topic && saved.time.replace('-', ':') === row.time && saved.place === row.place && saved.note === row.note))) throw new Error("Содержимое строк после записи отличается от подготовленного. Проверьте таблицу; повторная запись автоматически не запускалась.");
  return { written: response.written.length, skipped: schedule.length - freeDates.length + response.skipped.length, rows };
}

export async function replaceMeetingTopic(date: string, topic: string, options: TopicPlannerOptions = {}): Promise<void> {
  if (!isIsoTopicDate(date) || !isValidMeetingTopic(topic)) throw new Error("Формат: /topic_set ГГГГ-ММ-ДД | Тема из трёх или четырёх слов");
  const matching = (await readTopicContext(options)).filter(row => row.date === date);
  if (matching.length !== 1 || !matching[0].topic.trim()) throw new Error("Не найдена единственная заполненная тема на эту дату. Проверьте таблицу.");
  if (matching[0].topic === topic) return;
  await callTopicWriter({ action: "replace_topic", date: shortDate(date), expectedOldTopic: matching[0].topic, topic }, options);
  const saved = (await readTopicContext(options)).filter(row => row.date === date);
  if (saved.length !== 1 || saved[0].topic !== topic) throw new Error("Не удалось подтвердить новую тему. Проверьте таблицу.");
}
