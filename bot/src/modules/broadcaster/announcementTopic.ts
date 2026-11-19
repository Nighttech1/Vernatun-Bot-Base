/** A topic is authoritative source text, never a model summary. No silent truncation. */
export function validAnnouncementTopic(value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 160 && !/[\x00-\x1f\x7f\u2028\u2029]/u.test(value);
}

function plain(text: string): string {
  return text.replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}

function unwrap(text: string): string {
  let value = plain(text).replace(/^\*\*([\s\S]*)\*\*$/, "$1").replace(/^__([\s\S]*)__$/, "$1").trim();
  if ((value.startsWith("«") && value.endsWith("»")) || (value.startsWith('"') && value.endsWith('"'))) value = value.slice(1, -1).trim();
  return value;
}

/** Backward-compatible extraction only from explicit labels/quoted topic phrases or a marked heading. */
export function extractAnnouncementTopic(text: string): string | null {
  const lines = text.split(/\r?\n/);
  const labelled = new Set<string>();
  for (const line of lines) {
    const cleaned = plain(line).replace(/^[\s\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D]+/u, "").replace(/\*\*/g, "");
    const match = cleaned.match(/^(?:тема(?:\s+(?:встречи|разговора|занятия|вечера|обсуждения))?|название(?:\s+встречи)?)\s*[:—–-]\s*(.+)$/iu);
    if (match) { const title = unwrap(match[1]!); if (!validAnnouncementTopic(title)) return null; labelled.add(title); }
  }
  for (const explicit of plain(text).matchAll(/(?:на\s+тему|тема(?:\s+встречи)?\s*[:—–-]?)\s*[«"]([^»"\n]+)[»"]/giu)) {
    const title = unwrap(explicit[1]!);
    if (!validAnnouncementTopic(title)) return null;
    labelled.add(title);
  }
  if (labelled.size > 1) return null;
  if (labelled.size === 1) return [...labelled][0]!;
  const first = lines.find(line => plain(line).trim());
  if (!first) return null;
  const heading = first.match(/^\s*(?:#{1,3}\s+(.+)|\*\*(.+)\*\*\s*|<b>(.+)<\/b>\s*|<strong>(.+)<\/strong>\s*)$/iu);
  if (heading) {
    const title = unwrap(heading.slice(1).find(Boolean)!);
    if (validAnnouncementTopic(title) && !/^(?:вернатун|վերնատուն|разговорный клуб|анонс|друзья|жд[её]м|приглашаем|приходите|поговорим|встречаемся|сегодня|дата|время|место)(?:\b|[\s!,:])/iu.test(title) && !/^(?:\d|📅|🕐|📍)/u.test(title) && !/\b\d{1,2}:\d{2}\b/u.test(title) && !/^(?:понедельник|вторник|среда|четверг|пятница|суббота|воскресенье)(?:$|[\s,!:])/iu.test(title)) return title;
  }
  return null;
}

export function resolveAnnouncementTopic(text: string, stored?: unknown): string | null {
  return validAnnouncementTopic(stored) ? stored : extractAnnouncementTopic(text);
}
