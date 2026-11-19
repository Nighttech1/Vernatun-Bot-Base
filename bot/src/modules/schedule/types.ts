export const SCHEDULE_FIELDS = ["date", "startTime", "endTime", "kind", "title", "description", "location", "url", "image", "status"] as const;
export type ScheduleField = typeof SCHEDULE_FIELDS[number];
export type ScheduleEvent = {
  id: string; date: string; startTime: string; endTime?: string; kind: string; title: string; description: string;
  location: string; url: string; image: string; status: string; timezone: "Europe/Moscow";
};
export type ScheduleSnapshot = { revision: string; events: ScheduleEvent[] };
export type ScheduleOperation = { action: "add"; event: ScheduleEvent } | { action: "update"; id: string; changes: Partial<Record<ScheduleField, string>> } | { action: "cancel"; id: string };
export const SCHEDULE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SCHEDULE_STATUSES = ["Черновик", "Опубликовано", "Отменено"];

export function validScheduleDate(value: string): boolean {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
export function validScheduleTime(value: string): boolean { return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value); }

export function validScheduleField(field: ScheduleField, value: unknown, allowEmpty = true): value is string {
  if (typeof value !== "string" || value.length > (field === "description" ? 2000 : field === "url" || field === "image" ? 1500 : field === "location" ? 500 : field === "title" ? 160 : field === "kind" ? 80 : 200)) return false;
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value) || (field !== "description" && /[\r\n\u2028\u2029]/u.test(value))) return false;
  if (!value) return allowEmpty;
  if (["date", "startTime", "endTime"].includes(field)) return field === "date" ? validScheduleDate(value) : validScheduleTime(value);
  if (/^\s*[=+\-@]/u.test(value)) return false;
  if (field === "status") return SCHEDULE_STATUSES.includes(value);
  if (field === "url" || field === "image") { try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password; } catch { return false; } }
  return true;
}

export function assertScheduleEvent(value: unknown, complete = true): asserts value is ScheduleEvent {
  if (!value || typeof value !== "object") throw new Error("Некорректное событие расписания.");
  const event = value as Record<string, unknown>;
  if (typeof event.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(event.id) || event.timezone !== "Europe/Moscow") throw new Error("Некорректный ID или часовой пояс события.");
  const allowed = new Set<string>([...SCHEDULE_FIELDS, "id", "timezone"]);
  if (Object.keys(event).some(key => !allowed.has(key))) throw new Error("Неизвестное поле события.");
  for (const field of SCHEDULE_FIELDS) {
    if (field === "endTime" && event[field] === undefined) continue;
    if (!validScheduleField(field, event[field], !complete || !["date", "startTime", "kind", "title", "status"].includes(field))) throw new Error(`Некорректное поле расписания: ${field}.`);
  }
  if (event.endTime && event.startTime && String(event.endTime) < String(event.startTime)) throw new Error("Окончание раньше начала. Для ночной встречи уточните дату и время.");
}

export function validateScheduleOperations(value: unknown, snapshot: ScheduleSnapshot): ScheduleOperation[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) throw new Error("За один раз можно изменить от одного до десяти событий.");
  const existing = new Map(snapshot.events.map(event => [event.id, event]));
  const touched = new Set<string>();
  return value.map((candidate: unknown) => {
    if (!candidate || typeof candidate !== "object") throw new Error("Некорректное действие расписания.");
    const op = candidate as Record<string, unknown>;
    if (op.action === "add") {
      if (Object.keys(op).some(key => !["action", "event"].includes(key))) throw new Error("Лишние параметры нового события.");
      assertScheduleEvent(op.event);
      if (!SCHEDULE_UUID.test(op.event.id) || existing.has(op.event.id) || touched.has(op.event.id)) throw new Error("ID нового события уже используется.");
      touched.add(op.event.id);
      return { action: "add", event: { ...op.event } };
    }
    if (op.action !== "update" && op.action !== "cancel") throw new Error("Разрешены только добавление, изменение и отмена события.");
    if (typeof op.id !== "string" || !existing.has(op.id) || touched.has(op.id)) throw new Error("Событие не найдено или указано дважды. Уточните запрос.");
    touched.add(op.id);
    if (op.action === "cancel") {
      if (Object.keys(op).some(key => !["action", "id"].includes(key))) throw new Error("Лишние параметры отмены события.");
      return { action: "cancel", id: op.id };
    }
    if (Object.keys(op).some(key => !["action", "id", "changes"].includes(key)) || !op.changes || typeof op.changes !== "object" || Array.isArray(op.changes)) throw new Error("Некорректные изменения события.");
    const changes = op.changes as Partial<Record<ScheduleField, string>>;
    const entries = Object.entries(changes);
    if (!entries.length || entries.some(([field, val]) => !SCHEDULE_FIELDS.includes(field as ScheduleField) || !validScheduleField(field as ScheduleField, val))) throw new Error("Изменение содержит неизвестное поле или формулу.");
    assertScheduleEvent({ ...existing.get(op.id)!, ...changes });
    return { action: "update", id: op.id, changes: { ...changes } };
  });
}

export function applyScheduleOperations(snapshot: ScheduleSnapshot, operations: ScheduleOperation[]): ScheduleEvent[] {
  const events = snapshot.events.map(event => ({ ...event }));
  for (const op of operations) {
    if (op.action === "add") events.push({ ...op.event });
    else { const index = events.findIndex(event => event.id === op.id); if (index < 0) throw new Error("Событие исчезло."); events[index] = op.action === "cancel" ? { ...events[index]!, status: "Отменено" } : { ...events[index]!, ...op.changes }; }
  }
  return events;
}

const fieldLabels: Record<ScheduleField, string> = { date: "Дата", startTime: "Начало", endTime: "Окончание", kind: "Тип", title: "Название", description: "Описание", location: "Место", url: "Ссылка", image: "Изображение", status: "Статус" };
export function formatScheduleDiff(snapshot: ScheduleSnapshot, operations: ScheduleOperation[]): string {
  return operations.map((op, index) => {
    if (op.action === "add") return `${index + 1}. ДОБАВИТЬ ${op.event.title}\n${SCHEDULE_FIELDS.filter(field => op.event[field]).map(field => `${fieldLabels[field]}: ${op.event[field]}`).join("\n")}`;
    const previous = snapshot.events.find(event => event.id === op.id)!;
    if (op.action === "cancel") return `${index + 1}. ОТМЕНИТЬ ${previous.title || previous.kind} (${previous.date} ${previous.startTime}, ID ${op.id})\nСтатус: ${previous.status || "—"} → Отменено`;
    return `${index + 1}. ИЗМЕНИТЬ ${previous.title || previous.kind} (${previous.date} ${previous.startTime}, ID ${op.id})\n${Object.entries(op.changes).map(([field, val]) => `${fieldLabels[field as ScheduleField]}: ${previous[field as ScheduleField] || "—"} → ${val || "—"}`).join("\n")}`;
  }).join("\n\n");
}
