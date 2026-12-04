import telegramFetch from "node-fetch";
import sharp from "sharp";
import { Markup, type Context, type Telegraf, type Telegram } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import { requirePrivateCartelMember } from "../../admin/cartelAuth.js";
import type { EnvShape } from "../../env.js";
import { createTelegramProxyAgent } from "../../telegram/proxy.js";
import { meetingFormats } from "./meetingFormats.js";

const maxBytes = 15 * 1024 * 1024;
const uploadWindowMs = 20 * 60_000;
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const decoderFormats = new Set(["jpeg", "png", "webp"]);
type UploadSession = { slug: string; title: string; expiresAt: number };

async function downloadPhoto(telegram: Telegram, fileId: string, agent: ReturnType<typeof createTelegramProxyAgent>) {
  const url = await telegram.getFileLink(fileId);
  if (url.origin !== "https://api.telegram.org" || !url.pathname.startsWith("/file/bot")) {
    throw new Error("Unexpected Telegram file URL");
  }
  const response = await telegramFetch(url.href, { agent, timeout: 30_000, size: maxBytes, redirect: "error" });
  if (!response.ok) throw new Error("Telegram file unavailable");
  const image = sharp(await response.buffer(), { limitInputPixels: 32_000_000 });
  const { format } = await image.metadata();
  if (!format || !decoderFormats.has(format)) throw new Error("Unsupported photo format");
  return image.rotate().resize(1920, 1920, { fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
}

export function registerMeetingFormatPhotos(bot: Telegraf, prisma: PrismaClient, env: EnvShape) {
  const sessions = new Map<number, UploadSession>();
  const agent = createTelegramProxyAgent(env.telegramProxyUrl);
  const allowed = (ctx: Context) => requirePrivateCartelMember(ctx, prisma, env);
  const formats = async () => {
    const choices = new Map<string, string>(Object.values(meetingFormats).map(({ slug, title }) => [slug, title]));
    const departments = await prisma.department.findMany({
      where: { slug: { startsWith: "sheet-" }, events: { some: { sourceId: { not: null } } } },
      select: { slug: true, title: true },
      orderBy: { title: "asc" },
    });
    for (const { slug, title } of departments) choices.set(slug, title);
    return choices;
  };

  async function chooseFormat(ctx: Context) {
    if (!await allowed(ctx) || !ctx.from) return;
    sessions.delete(ctx.from.id);
    const choices = await formats();
    await ctx.reply("Выбери формат встречи, к которому нужно добавить фото.", Markup.inlineKeyboard(
      [...choices].map(([slug, title]) => [Markup.button.callback(title, `format_photo:${slug}`)]),
    ));
  }

  bot.command("format_photos", chooseFormat);
  bot.action("format_photos", async ctx => {
    await ctx.answerCbQuery().catch(() => {});
    await chooseFormat(ctx);
  });
  bot.action(/^format_photo:([\w-]{1,45})$/, async ctx => {
    await ctx.answerCbQuery().catch(() => {});
    if (!await allowed(ctx)) return;
    const slug = ctx.match[1]!;
    const title = (await formats()).get(slug);
    if (!title) {
      await ctx.reply("Формат недоступен. Откройте /format_photos ещё раз.");
      return;
    }
    sessions.set(ctx.from.id, { slug, title, expiresAt: Date.now() + uploadWindowMs });
    await ctx.reply(
      `Выбран формат «${title}». Пришли фото по одному или альбомом. Каждый снимок сразу появится в галерее этого формата. Можно также отправить JPEG, PNG или WebP файлом до 15 МБ.`,
      Markup.inlineKeyboard([[Markup.button.callback("Готово", "format_photo_done"), Markup.button.callback("Сменить формат", "format_photos")]]),
    );
  });
  bot.action("format_photo_done", async ctx => {
    await ctx.answerCbQuery().catch(() => {});
    if (!await allowed(ctx)) return;
    sessions.delete(ctx.from.id);
    await ctx.reply("Загрузка завершена. Чтобы добавить ещё фото, открой /format_photos.");
  });

  bot.on(["photo", "document"], async (ctx, next) => {
    if (ctx.chat.type !== "private") return next();
    const session = sessions.get(ctx.from.id);
    if (!session) return next();
    if (session.expiresAt <= Date.now()) {
      sessions.delete(ctx.from.id);
      await ctx.reply("Время загрузки истекло. Открой /format_photos и снова выбери формат.");
      return;
    }
    if (!await allowed(ctx)) return;
    const file = "photo" in ctx.message ? ctx.message.photo.at(-1) : ctx.message.document;
    if (!file || (file.file_size ?? 0) > maxBytes || ("document" in ctx.message && !imageTypes.has(ctx.message.document.mime_type ?? ""))) {
      await ctx.reply("Пришли фото или файл JPEG, PNG либо WebP размером до 15 МБ.");
      return;
    }
    let added: { count: number };
    try {
      const image = await downloadPhoto(ctx.telegram, file.file_id, agent);
      added = await prisma.meetingFormatPhoto.createMany({
        data: { formatSlug: session.slug, telegramFileKey: file.file_unique_id, image },
        skipDuplicates: true,
      });
    } catch {
      await ctx.reply("Не удалось добавить фото. Попробуй отправить его ещё раз как обычное фото Telegram.");
      return;
    }
    await ctx.reply(added.count ? `Фото добавлено в «${session.title}».` : `Это фото уже есть в «${session.title}».`);
  });
}
