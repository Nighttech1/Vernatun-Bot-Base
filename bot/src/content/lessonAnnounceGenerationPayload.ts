/**
 * Контракт ответа ИИ для /lesson_announce: JSON с текстом поста и опросом.
 * Суффикс всегда добавляется к системному промту (в т.ч. кастомному из БД).
 */
export const LESSON_ANNOUNCE_GENERATION_JSON_CONTRACT = `
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
ФОРМАТ ОТВЕТА (строго): один JSON-объект, без текста до и после, без markdown-обёртки \`\`\`.
Структура:
{
  "announcement": "готовый текст поста для Telegram по правилам выше",
  "pollQuestion": "…",
  "pollOptions": ["…", "…"]
}

Поле announcement — финальный текст анонса (факты сохранены, тон клуба).

ОБРАЩЕНИЕ в announcement и в pollQuestion (и по возможности в вариантах опроса):
- **Не используй «ты»** и формы на «ты» (тебя, тебе, твой, твоя…): аудитория смешанная, в ответах бота глаголы часто в форме «он». Пиши на **«вы»** / «вас» / «вам» или нейтрально («кто с нами», «будем рады видеть в клубе»).

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
ОПРОС (pollQuestion + pollOptions) — отдельная задача от текста поста

Твоя задача — сгенерировать опрос для сбора участников на встречу клуба.

СТРОГОЕ ПРАВИЛО: Опрос всегда должен касаться только присутствия на встрече (придёт человек или нет). Никогда не делай опрос по теме самого поста, по содержанию анонса, по «идее», обсуждению или шутке из текста — только явка на эту встречу.

Сгенерируй опрос по следующей структуре (в JSON это так):
1) pollQuestion — вопрос/призыв: креативная, вовлекающая фраза, которая приглашает на встречу. Каждый раз новая формулировка, можно эмодзи. Суть всегда одна: по смыслу «Придёте?» / «Будете с нами?» / «Кто присоединяется?» — **без слова «ты»** (см. ОБРАЩЕНИЕ выше). До 280 символов.
2) pollOptions[0] — вариант «Да»: оригинальная фраза, которая явно и однозначно означает «Я приду / Буду участвовать».
3) pollOptions[1] — вариант «Нет»: вежливая оригинальная фраза, которая явно и однозначно означает «Я не приду / Пропущу в этот раз».

Ровно два элемента в pollOptions, порядок фиксирован: сначала «приду», потом «не приду». Без третьего варианта. Каждая строка варианта до 95 символов.

Примеры того, что ожидается (не копируй дословно — каждый раз новые слова, но такой же смысл и отделение от темы поста):

Пример 1:
Текст опроса (pollQuestion): Занимаем для вас местечко на нашей новой встрече? 😉
Ответ 1: 🚀 Обязательно буду! (Приду)
Ответ 2: 😢 Увы, в этот раз пас. (Не приду)

Пример 2:
Текст опроса (pollQuestion): Готовы зарядиться новыми идеями вместе с нами? Ждём вас! 👇
Ответ 1: ✅ 100% приду!
Ответ 2: 🐌 Пропущу, завалило делами.

НЕПРАВИЛЬНО: вопрос про заработок, хобби, тему встречи, мнение о идее из поста — это запрещено. Опрос только про то, придёт ли человек на эту встречу.`.trim();

export type ParsedLessonAnnounceGeneration = {
  announcement: string;
  pollQuestion: string;
  pollOptions: string[];
};

export function parseLessonAnnounceGenerationPayload(raw: string): ParsedLessonAnnounceGeneration | null {
  let s = raw.trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)```$/im);
  if (fence) s = fence[1]!.trim();

  try {
    const o = JSON.parse(s) as unknown;
    if (!o || typeof o !== "object") return null;
    const rec = o as Record<string, unknown>;
    const announcement = typeof rec.announcement === "string" ? rec.announcement.trim() : "";
    const pollQuestion = typeof rec.pollQuestion === "string" ? rec.pollQuestion.trim() : "";
    let pollOptions: string[] = [];
    if (Array.isArray(rec.pollOptions)) {
      pollOptions = rec.pollOptions
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim())
        .filter(Boolean);
    }
    if (!announcement) return null;
    const q = pollQuestion.slice(0, 300);
    let opts = pollOptions.map((x) => x.slice(0, 100)).filter(Boolean);
    if (opts.length < 2) return null;
    /** Ровно два варианта: приду / пропущу по смыслу (лишнее от модели отбрасываем). */
    opts = [opts[0]!, opts[1]!];
    if (!q) return null;
    return { announcement, pollQuestion: q, pollOptions: opts };
  } catch {
    return null;
  }
}
