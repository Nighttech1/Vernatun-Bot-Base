import { createHmac, randomUUID } from "node:crypto";
import { SCHEDULE_FIELDS, assertScheduleEvent, validateScheduleOperations, applyScheduleOperations, type ScheduleSnapshot, type ScheduleOperation, type ScheduleEvent } from "./types.js";

export type ScheduleClientOptions = { url?: string; secret?: string; fetchImpl?: typeof fetch; now?: () => number };
export type ScheduleEnvelope = { version: 1; timestamp: number; requestId: string; payload: string; signature: string };
export function createScheduleEnvelope(payloadData: object, options: ScheduleClientOptions = {}): ScheduleEnvelope {
  const secret = options.secret ?? process.env.VERNATUN_TOPICS_WRITE_SECRET;
  if (!secret || secret.length < 32) throw new Error("Подключение расписания к Google Таблице ещё не настроено.");
  const timestamp = (options.now ?? Date.now)(), requestId = randomUUID(), payload = JSON.stringify(payloadData);
  if (payload.length > 40000) throw new Error("Слишком большой запрос изменения расписания.");
  return { version: 1, timestamp, requestId, payload, signature: createHmac("sha256", secret).update(`${timestamp}\n${requestId}\n${payload}`).digest("hex") };
}
export async function sendScheduleEnvelope(envelope: ScheduleEnvelope, options: ScheduleClientOptions = {}): Promise<Record<string, unknown>> {
  let url: URL;
  try { url = new URL(options.url ?? process.env.VERNATUN_TOPICS_WRITE_URL ?? ""); } catch { throw new Error("Подключение расписания к Google Таблице ещё не настроено."); }
  if (url.protocol !== "https:" || url.hostname !== "script.google.com" || !/^\/macros\/s\/[^/]+\/exec$/.test(url.pathname) || url.username || url.password || url.search || url.hash) throw new Error("Некорректная настройка подключения расписания.");
  let data: unknown;
  try {
    const response = await (options.fetchImpl ?? fetch)(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(envelope), signal: AbortSignal.timeout(45000) });
    const text = await response.text();
    if (!response.ok || text.length > 2_000_000) throw new Error("http");
    data = JSON.parse(text);
  } catch { throw new Error("Не удалось подтвердить ответ таблицы. Автоматического повтора записи нет: проверьте расписание перед новой командой."); }
  if (!data || typeof data !== "object" || (data as Record<string, unknown>).ok !== true) {
    const reason = data && typeof data === "object" ? (data as Record<string, unknown>).error : "invalid_response";
    if (reason === "conflict") throw new Error("Расписание уже изменилось. Откройте его заново и подготовьте новое превью; запись не выполнена.");
    if (reason === "invalid_request" || reason === "schema_mismatch") throw new Error("Редактирование расписания ещё не подключено либо формат листа отличается. Администратору нужно обновить подключение Google Таблицы; первый лист не менялся.");
    throw new Error("Таблица не подтвердила изменение расписания. Проверьте подключение и строки перед повтором.");
  }
  return data as Record<string, unknown>;
}
export async function readSchedule(options: ScheduleClientOptions = {}): Promise<ScheduleSnapshot> {
  const data = await sendScheduleEnvelope(createScheduleEnvelope({ action: "events_read" }, options), options);
  if (data.action !== "events_read" || typeof data.revision !== "string" || !/^[a-f0-9]{64}$/.test(data.revision) || !Array.isArray(data.events) || data.events.length > 2000) throw new Error("Таблица вернула неподходящий формат расписания.");
  const seen = new Set<string>();
  for (const event of data.events) { assertScheduleEvent(event, false); if (seen.has(event.id)) throw new Error("В расписании найдены повторяющиеся ID. Исправьте таблицу перед записью."); seen.add(event.id); }
  return { revision: data.revision, events: data.events };
}
export function prepareScheduleApply(snapshot: ScheduleSnapshot, operations: ScheduleOperation[], options: ScheduleClientOptions = {}): { operationId: string; envelope: ScheduleEnvelope } {
  const validated = validateScheduleOperations(operations, snapshot), operationId = randomUUID();
  return { operationId, envelope: createScheduleEnvelope({ action: "events_apply", operationId, baseRevision: snapshot.revision, operations: validated }, options) };
}
export async function applyScheduleChange(snapshot: ScheduleSnapshot, operations: ScheduleOperation[], envelope: ScheduleEnvelope, options: ScheduleClientOptions = {}): Promise<ScheduleSnapshot> {
  const current = await readSchedule(options);
  if (current.revision !== snapshot.revision) throw new Error("Расписание изменилось после превью. Ничего не записано; подготовьте новое превью.");
  const response = await sendScheduleEnvelope(envelope, options);
  if (response.action !== "events_apply") throw new Error("Таблица не подтвердила изменение расписания.");
  const readback = await readSchedule(options);
  const expected = applyScheduleOperations(snapshot, operations);
  const affected = operations.map(op => op.action === "add" ? op.event.id : op.id);
  const equal = (a: ScheduleEvent | undefined, b: ScheduleEvent | undefined) => !!a && !!b && a.id === b.id && a.timezone === b.timezone && SCHEDULE_FIELDS.every(field => (a[field] ?? "") === (b[field] ?? ""));
  if (affected.some(id => !equal(expected.find(event => event.id === id), readback.events.find(event => event.id === id)))) throw new Error("Содержимое после записи отличается от одобренного. Автоматического повтора нет; проверьте расписание.");
  return readback;
}
