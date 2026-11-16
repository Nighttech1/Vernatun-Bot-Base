import type { Telegraf } from "telegraf";
import type { MessageEntity } from "@telegraf/types";

/** Команда бота: /draft_post, не дробь в адресе «23/9». */
const BOT_COMMAND_IN_TEXT =
  /(?:^|\s)(\/[A-Za-z][A-Za-z0-9_]{0,31})(?:@[A-Za-z][A-Za-z0-9_]*)?(?=\s|$|[.,!?;:])/;

export function textMayContainBotCommand(text: string): boolean {
  return BOT_COMMAND_IN_TEXT.test(text);
}

/** Индекс «/» начала команды или -1 (23/9 не считается). */
export function findBotCommandSlashIndex(text: string): number {
  const m = BOT_COMMAND_IN_TEXT.exec(text);
  if (!m || m.index === undefined) return -1;
  const slashAt = text.indexOf("/", m.index);
  return slashAt >= 0 ? slashAt : -1;
}

/**
 * Telegraf в Composer.command смотрит только на entities[0]: type bot_command и offset 0.
 * В личке Telegram часто шлёт: пробелы перед /, другие сущности раньше bot_command, пустой entities.
 */
export function normalizeLeadingBotCommandEntityMiddleware(bot: Telegraf): void {
  bot.use((ctx, next) => {
    const msg = ctx.message;
    if (!msg || !("text" in msg) || typeof msg.text !== "string") {
      return next();
    }

    let text = msg.text;
    if (!textMayContainBotCommand(text)) {
      return next();
    }

    trimLeadingWhitespaceAndShiftEntities(msg);

    text = msg.text;
    if (!text.startsWith("/")) {
      alignTextToFirstBotCommandOrSlash(msg);
      text = msg.text;
    }

    if (!text.startsWith("/")) {
      return next();
    }

    if (!msg.entities?.length) {
      const synthetic = syntheticLeadingBotCommandEntity(text);
      if (synthetic) {
        msg.entities = [synthetic];
      }
      return next();
    }

    const entities = msg.entities;
    const leadingAt0 = entities.filter(
      (e): e is MessageEntity => e.type === "bot_command" && e.offset === 0,
    );

    if (leadingAt0.length === 0) {
      const synthetic = syntheticLeadingBotCommandEntity(text);
      if (synthetic) {
        msg.entities = [synthetic];
      }
      return next();
    }

    const primary = leadingAt0.reduce((a, b) => (a.length <= b.length ? a : b));
    if (entities[0] === primary) {
      return next();
    }
    msg.entities = [primary, ...entities.filter((e) => e !== primary)];
    return next();
  });
}

/** Убираем ведущие пробелы в text и сдвигаем сущности (offset в UTF-16, как в Telegram). */
function trimLeadingWhitespaceAndShiftEntities(msg: { text: string; entities?: MessageEntity[] }): void {
  const raw = msg.text;
  const trimmed = raw.replace(/^\s+/, "");
  const cut = raw.length - trimmed.length;
  if (cut === 0) return;

  msg.text = trimmed;
  if (!msg.entities?.length) return;

  msg.entities = msg.entities
    .map((e) => ({ ...e, offset: e.offset - cut }))
    .filter((e) => e.offset + e.length > 0);
}

/**
 * Если после пробелов первая значимая позиция — не начало текста для Telegraf (offset 0),
 * отрезаем префикс до первого символа `/` команды и сдвигаем сущности.
 */
function alignTextToFirstBotCommandOrSlash(msg: { text: string; entities?: MessageEntity[] }): void {
  const t = msg.text;
  const cmdEntities = (msg.entities ?? []).filter((e): e is MessageEntity => e.type === "bot_command");
  let cut = 0;

  if (cmdEntities.length > 0) {
    const minOff = Math.min(...cmdEntities.map((e) => e.offset));
    if (minOff > 0 && minOff < t.length && t[minOff] === "/") {
      cut = minOff;
    }
  }

  if (cut === 0) {
    const idx = findBotCommandSlashIndex(t);
    if (idx > 0) {
      const syn = syntheticLeadingBotCommandEntity(t.slice(idx));
      if (syn) cut = idx;
    }
  }

  if (cut <= 0) return;

  msg.text = t.slice(cut);
  if (!msg.entities?.length) {
    const synthetic = syntheticLeadingBotCommandEntity(msg.text);
    if (synthetic) msg.entities = [synthetic];
    return;
  }

  msg.entities = msg.entities
    .map((e) => ({ ...e, offset: e.offset - cut }))
    .filter((e) => e.offset + e.length > 0);
}

function syntheticLeadingBotCommandEntity(text: string): MessageEntity | null {
  const m = text.match(/^(\/[A-Za-z][A-Za-z0-9_]{0,31})(@[A-Za-z][A-Za-z0-9_]*)?/);
  if (!m || m.index !== 0) return null;
  return {
    type: "bot_command",
    offset: 0,
    length: m[0].length,
  };
}
