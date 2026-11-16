import type { Context, Telegraf } from "telegraf";
import { Input } from "telegraf";
import { fetchTelegramFile } from "../telegram/proxy.js";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { requirePrivateCartelMember, isCartelMember } from "../admin/cartelAuth.js";
import {
  announceDestinationsConfigured,
  formatPublishDestinationsHint,
  resolveAnnouncePublishDestinations,
} from "../modules/shared/publishTargets.js";
import { getChatRoutingSnapshot } from "../runtimeTracked.js";
import { publishLessonAnnounceBroadcast } from "./lessonAnnounceBroadcast.js";
import { runChatCompletion } from "../llm/chatCompletion.js";
import { buildAiKeys, type AiEnvKeys } from "../llm/keys.js";
import {
  editLessonAnnounceTemplateWithPolza,
  resolvePolzaImageModel,
} from "../llm/lessonPosterImage.js";
import { sendFullAnnounceDraftPreview } from "./lessonAnnouncePreview.js";
import { writeLessonAnnounceReady } from "./lessonAnnounceCache.js";
import {
  clearLessonAnnounceUser,
  deleteAwaitingBaseImage,
  deleteAwaitingDraft,
  deleteAwaitingGenerationPromptReplace,
  deleteAwaitingPicture,
  deleteAwaitingTemplateInstruction,
  getAwaitingBaseImage,
  getAwaitingDraft,
  getAwaitingGenerationPromptReplace,
  getAwaitingPicture,
  getAwaitingTemplateInstruction,
  getLessonAnnounceSession,
  setAwaitingBaseImage,
  setAwaitingDraft,
  setAwaitingGenerationPromptReplace,
  setAwaitingPicture,
  setAwaitingTemplateInstruction,
  setLessonAnnounceSession,
  type LessonAnnounceSession,
} from "./lessonAnnounceSessions.js";
import { sendLessonAnnouncePreflightToUser } from "./lessonAnnouncePreflightSend.js";
import { normalizePollForTelegram } from "./lessonAnnounceAttendancePoll.js";
import {
  LESSON_ANNOUNCE_GENERATION_JSON_CONTRACT,
  parseLessonAnnounceGenerationPayload,
} from "./lessonAnnounceGenerationPayload.js";

const AWAIT_PICTURE_MS = 45 * 60 * 1000;
const AWAIT_DRAFT_MS = 30 * 60 * 1000;
const TELEGRAM_MSG_SAFE = 4000;

/** Встроенный системный промт, если в базе не задан свой (см. /lesson_announce_revise). */
export const DEFAULT_LESSON_ANNOUNCE_GENERATION_SYSTEM_PROMPT = `Ты голос дружеского клуба «Вернатун» (язык, культура, тепло и лёгкий юмор).
Админ дал сухое описание того, что будет на встрече. Ответ строго в JSON (схема — блок в конце этого сообщения).

Текст поста (поле announcement):
- ярко, живо, по-дружески, умеренно эмодзи (без перегруза);
- лёгкая самоирония и тепло — да, токсичность и снобизм — нет;
- **все факты** из описания сохрани: дата, время, место, формат, тема, языки, особенности;
- без преамбулы вроде «Вот анонс:», сразу текст для публикации;
- по объёму — столько, сколько нужно для ясности (обычно один–несколько коротких абзацев), не раздувай воду;
- **не пиши слово «ты»** и не обращайся на «ты» (избегай и «тебя», «тебе», «твой»…): в клубе и парни, и девушки, а дальше в переписке бот часто ставит глаголы как для мужского рода — путаница выходит. Лучше **«вы»** / вежливое множественное или нейтральные фразы без прямого «ты».

Опрос (pollQuestion + pollOptions): только явка на встречу — **никогда** не по теме текста анонса. Ровно два варианта: «приду» и «не приду» по смыслу; креативные формулировки, новые каждый раз. Полные ограничения, структура и примеры — в блоке «ОПРОС» в конце этого сообщения (JSON-контракт).`;

function aiKeys(env: EnvShape): AiEnvKeys {
  return buildAiKeys(env);
}

function chunkUtf16(s: string, maxLen: number): string[] {
  if (s.length <= maxLen) return [s];
  const out: string[] = [];
  for (let i = 0; i < s.length; i += maxLen) {
    out.push(s.slice(i, i + maxLen));
  }
  return out;
}

async function replyLongText(ctx: Context, text: string): Promise<void> {
  const parts = chunkUtf16(text, TELEGRAM_MSG_SAFE);
  for (const part of parts) {
    await ctx.reply(part);
  }
}

async function runLessonTemplateImageEdit(
  ctx: Context,
  env: EnvShape,
  prisma: PrismaClient,
  uid: number,
  s: LessonAnnounceSession,
  instruction: string,
): Promise<void> {
  const row = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: { lessonAnnounceBaseImage: true, lessonAnnounceBaseImageMime: true },
  });
  if (!row?.lessonAnnounceBaseImage || row.lessonAnnounceBaseImage.length < 32) {
    await ctx.reply("В базе нет шаблона картинки. Загрузите: /lesson_announce_base_image");
    return;
  }
  if (!env.polzaApiKey) {
    await ctx.reply(
      "Правка шаблона делается через Polza Media API: задайте POLZA_API_KEY в настройках. " +
        "В LLM_IMAGE_MODEL укажите модель, которая поддерживает входное изображение + текст (см. документацию Polza).",
    );
    return;
  }
  const mime = row.lessonAnnounceBaseImageMime?.trim() || "image/jpeg";
  const buf = Buffer.from(row.lessonAnnounceBaseImage);
  const model = resolvePolzaImageModel(aiKeys(env));
  await ctx.reply("Обновляю картинку по шаблону через нейросеть…");
  const r = await editLessonAnnounceTemplateWithPolza(env.polzaApiKey, model, instruction, buf, mime);
  if (!r.ok) {
    await ctx.reply(`Не вышло: ${r.error}`);
    return;
  }
  const chatId = ctx.from?.id;
  if (chatId == null) return;
  try {
    const sent = await ctx.telegram.sendPhoto(chatId, Input.fromBuffer(r.buffer, "lesson-announce.png"));
    const photos = sent.photo;
    const fid = photos?.length ? photos[photos.length - 1]!.file_id : undefined;
    if (fid) {
      s.fileId = fid;
      s.at = Date.now();
      setLessonAnnounceSession(uid, s);
    }
    await ctx.telegram.deleteMessage(chatId, sent.message_id).catch(() => {});
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await ctx.reply(`Картинка сгенерирована, но не удалось загрузить в Telegram: ${msg}`);
    return;
  }
  await ctx.reply("Картинка обновлена. Ниже — полный предпросмотр поста. Отправка: /lesson_announce_send");
  await pushFullPreview(ctx, prisma, uid);
}

function extractAfterCommand(text: string, cmd: RegExp): string {
  const m = text.trim().match(cmd);
  return (m?.[1] ?? "").trim();
}

async function pushFullPreview(ctx: Context, prisma: PrismaClient, uid: number): Promise<void> {
  const s = getLessonAnnounceSession(uid);
  if (!s?.text.trim()) return;
  const { question, options } = normalizePollForTelegram(s.pollQuestion, s.pollOptions);
  await writeLessonAnnounceReady(prisma, s.text.trim(), s.fileId ?? null, question, options);
  await sendFullAnnounceDraftPreview(
    ctx.telegram,
    uid,
    {
      fileId: s.fileId,
      text: s.text,
      pollQuestion: question,
      pollOptions: options,
    },
    { includeAttendancePoll: true },
  );
}

async function resolveGenerationSystemPrompt(prisma: PrismaClient): Promise<string> {
  const row = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: { lessonAnnounceGenerationSystemPrompt: true },
  });
  const custom = row?.lessonAnnounceGenerationSystemPrompt?.trim();
  if (custom && custom.length > 0) return custom;
  return DEFAULT_LESSON_ANNOUNCE_GENERATION_SYSTEM_PROMPT;
}

/**
 * Анонсы: текст по описанию встречи → опционально фото → предпросмотр в том же личном чате → /lesson_announce_send в клубный чат.
 * Все команды модуля — только участникам Картеля, только в личке.
 */
export function registerLessonAnnounceFromPhoto(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command("lesson_announce_help", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    await ctx.reply(
      "📌 Анонсы встреч клуба «Вернатун» (только Картель, только в этом личном чате)\n\n" +
        "1) /lesson_announce — опишите встречу следующим сообщением (или в том же сообщении с новой строки после команды).\n" +
        "2) Бот пришлёт **полный черновик поста сюда же** — в этот чат с вами (в группу ничего не уходит, пока не вызовете отправку).\n" +
        "3) Картинка к посту:\n" +
        "   • /lesson_announce_picture — прислать готовое фото следующим сообщением;\n" +
        "   • шаблон в базе: /lesson_announce_base_image → фото; затем /lesson_announce_picture_template и текст, что поменять — правка через модель картинок (.env LLM_IMAGE_MODEL).\n" +
        "4) Правки **текущего черновика поста**:\n" +
        "   • снова вызовите /lesson_announce с новым описанием встречи — бот перегенерирует текст;\n" +
        "   • /lesson_announce_revise — **не правит черновик**: показывает **системный промт** для нейросети и позволяет **одним следующим сообщением** сохранить новый промт (стиль поля announcement). К нему бот **всегда сам** добавляет блок с форматом JSON и опросом.\n" +
        "   • /lesson_announce_preflight — показать сюда же полный префлайт (текст + картинка): последний актуальный вариант, в т.ч. после отправки в группу, если нового черновика ещё не делали.\n" +
        "5) /lesson_announce_send — публикует черновик в целевой чат и сразу **неанонимный опрос из двух вариантов** (буду / не буду по смыслу — формулировки каждый раз новые, задаёт нейросеть вместе с постом; отдельной команды для опроса нет).\n\n" +
        "**/lesson_announce_revise** (два шага): сначала команда без текста; бот пришлёт актуальный промт; следующим сообщением — **целиком новый промт** для ИИ (или слово **сброс** — вернуть встроенный текст по умолчанию).\n\n" +
        "Шаблон картинки: /lesson_announce_base_image, /lesson_announce_base_image_clear.\n" +
        "Напоминания в личку по дням недели (московское время): /lesson_announce_schedule; доп. получатели: target\n" +
        "Авто-публикация по дате и времени: /lesson_announce_publish_slots; стоп: /lesson_announce_publish_stop; снять стоп: /lesson_announce_publish_resume.\n\n" +
        "Нужны ключи к нейросети; правка шаблона картинки — Polza (POLZA_API_KEY) и LLM_IMAGE_MODEL.",
    );
  });

  const runDescriptionFlow = async (ctx: Context) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;

    deleteAwaitingPicture(uid);
    deleteAwaitingGenerationPromptReplace(uid);

    const raw = ctx.message && "text" in ctx.message ? ctx.message.text : "";
    const description = extractAfterCommand(raw, /^\/lesson_announce(?:@\w+)?\s*([\s\S]*)$/i);

    if (description.trim()) {
      await generateFunAnnouncementFromDescription(ctx, env, prisma, uid, description.trim());
      return;
    }

    setAwaitingDraft(uid, Date.now() + AWAIT_DRAFT_MS);
    await ctx.reply(
      "Опишите следующим сообщением, что будет на встрече: когда, где, в каком формате, какая тема, для кого.\n" +
        "Я соберу живой дружеский анонс и пришлю **полный черновик сюда же**, в этот чат.\n\n" +
        "Можно одним сообщением: сначала строка /lesson_announce, с новой строки ваше описание.",
    );
  };

  bot.command("lesson_announce", async (ctx) => {
    await runDescriptionFlow(ctx);
  });

  bot.command("lesson_announce_picture", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;

    const s = getLessonAnnounceSession(uid);
    if (!s?.text.trim()) {
      await ctx.reply("Сначала сделайте текст анонса: /lesson_announce и опишите встречу.");
      return;
    }

    deleteAwaitingDraft(uid);
    deleteAwaitingBaseImage(uid);
    deleteAwaitingTemplateInstruction(uid);
    deleteAwaitingGenerationPromptReplace(uid);
    setAwaitingPicture(uid, Date.now() + AWAIT_PICTURE_MS);
    await ctx.reply(
      "Пришлите следующим сообщением фотографию для поста. После загрузки пришлю полный черновик с текстом и картинкой **сюда же**.\n" +
        "Если снова вызвать /lesson_announce_picture и прислать другое фото — картинка заменится.",
    );
  });

  bot.command("lesson_announce_base_image", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;
    deleteAwaitingDraft(uid);
    deleteAwaitingPicture(uid);
    deleteAwaitingTemplateInstruction(uid);
    deleteAwaitingGenerationPromptReplace(uid);
    setAwaitingBaseImage(uid, Date.now() + AWAIT_PICTURE_MS);
    await ctx.reply(
      "Пришлите следующим сообщением **базовую** картинку анонса (шаблон с расписанием). Она сохранится в базе бота.\n" +
        "Потом в черновике анонса можно вызвать /lesson_announce_picture_template и описать, что поменять — бот сгенерирует новую картинку через модель из LLM_IMAGE_MODEL.\n\n" +
        "Удалить шаблон: /lesson_announce_base_image_clear",
    );
  });

  bot.command("lesson_announce_base_image_clear", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid != null) deleteAwaitingBaseImage(uid);
    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { lessonAnnounceBaseImage: null, lessonAnnounceBaseImageMime: null },
    });
    await ctx.reply("Сохранённый шаблон картинки анонса удалён из базы.");
  });

  bot.command("lesson_announce_picture_template", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;
    const s = getLessonAnnounceSession(uid);
    if (!s?.text.trim()) {
      await ctx.reply("Сначала текст черновика: /lesson_announce …");
      return;
    }
    const raw = ctx.message && "text" in ctx.message ? ctx.message.text : "";
    const instruction = extractAfterCommand(raw, /^\/lesson_announce_picture_template(?:@\w+)?\s*([\s\S]*)$/i);
    if (instruction.trim()) {
      deleteAwaitingTemplateInstruction(uid);
      await runLessonTemplateImageEdit(ctx, env, prisma, uid, s, instruction.trim());
      return;
    }
    deleteAwaitingDraft(uid);
    deleteAwaitingPicture(uid);
    deleteAwaitingBaseImage(uid);
    deleteAwaitingGenerationPromptReplace(uid);
    setAwaitingTemplateInstruction(uid, Date.now() + AWAIT_DRAFT_MS);
    await ctx.reply(
      "Напишите **следующим сообщением**, что изменить на шаблоне (например: время 19:00, встреча — ул. Примерная, 10).\n" +
        "Нужен сохранённый шаблон (/lesson_announce_base_image) и ключ Polza с моделью картинок в LLM_IMAGE_MODEL.",
    );
  });

  bot.command("lesson_announce_revise", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;

    const raw = ctx.message && "text" in ctx.message ? ctx.message.text : "";
    const extra = extractAfterCommand(raw, /^\/lesson_announce_revise(?:@\w+)?\s*([\s\S]*)$/i);
    if (extra.trim()) {
      await ctx.reply(
        "Отправьте команду **без текста** в той же строке:\n/lesson_announce_revise\n\n" +
          "Следующим **отдельным** сообщением пришлите **целиком** новый системный промт для нейросети (как она должна писать анонсы) " +
          "или одно слово **сброс** — вернуть встроенный промт по умолчанию.",
      );
      return;
    }

    const effective = await resolveGenerationSystemPrompt(prisma);
    const row = await prisma.contentConfig.findUnique({
      where: { id: 1 },
      select: { lessonAnnounceGenerationSystemPrompt: true },
    });
    const hasCustom = !!(row?.lessonAnnounceGenerationSystemPrompt?.trim());

    await ctx.reply(
      hasCustom
        ? "Ниже — **текущий сохранённый** системный промт для генерации анонсов (его видит нейросеть при /lesson_announce). " +
            "Следующим сообщением пришлите **новый промт целиком** (до ~4000 символов в одном сообщении) или **сброс**, чтобы вернуть встроенный текст по умолчанию."
        : "Сейчас действует **встроенный** промт по умолчанию (полный текст ниже). Чтобы задать **свой** на все будущие анонсы — следующим сообщением пришлите **новый промт целиком**.",
    );
    await replyLongText(ctx, effective);

    setAwaitingGenerationPromptReplace(uid, Date.now() + AWAIT_DRAFT_MS);
    deleteAwaitingDraft(uid);
  });

  bot.command("lesson_announce_send", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;
    const s = getLessonAnnounceSession(uid);
    if (!s?.text.trim()) {
      await ctx.reply("Нет текста черновика. Сначала /lesson_announce с описанием встречи.");
      return;
    }

    const routing = await getChatRoutingSnapshot(prisma);
    const dest = resolveAnnouncePublishDestinations(env, routing.listenMode);
    if (!announceDestinationsConfigured(dest)) {
      await ctx.reply(
        "Некуда отправить анонс: задайте TELEGRAM_CHANNEL_ID (канал) и/или MAIN_CHAT_ID, либо переключите /bot_listen all.",
      );
      return;
    }

    const { question: pollQ, options: pollOpts } = normalizePollForTelegram(s.pollQuestion, s.pollOptions);
    const pub = await publishLessonAnnounceBroadcast(ctx.telegram, env, routing.listenMode, {
      text: s.text,
      fileId: s.fileId ?? null,
      pollQuestion: pollQ,
      pollOptions: pollOpts,
    });
    if (!pub.ok) {
      await ctx.reply(`Не удалось отправить: ${pub.error}`);
      return;
    }
    await writeLessonAnnounceReady(prisma, s.text.trim(), s.fileId ?? null, pollQ, pollOpts);
    await ctx.reply(
      `Отправлено в: ${pub.hint}. Последняя версия анонса сохранена для префлайта и напоминаний.`,
    );
    clearLessonAnnounceUser(uid);
  });

  bot.command("lesson_announce_preflight", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;

    const routing = await getChatRoutingSnapshot(prisma);
    const dest = resolveAnnouncePublishDestinations(env, routing.listenMode);
    const where = announceDestinationsConfigured(dest)
      ? formatPublishDestinationsHint(dest)
      : "цели не настроены — TELEGRAM_CHANNEL_ID, MAIN_CHAT_ID, /bot_listen";
    await ctx.reply(
      `Префлайт — так пост увидят в группе (${where}). В чат ещё ничего не отправлено. Готовы — /lesson_announce_send.`,
    );
    await sendLessonAnnouncePreflightToUser(ctx.telegram, prisma, uid);
  });

  bot.on("message", async (ctx, next) => {
    if (ctx.chat?.type !== "private") return next();
    const uid = ctx.from?.id;
    if (uid == null) return next();
    const msg = ctx.message;
    if (!msg) return next();

    const cartel = await isCartelMember(prisma, env, uid);
    if (!cartel) return next();

    const promptReplaceUntil = getAwaitingGenerationPromptReplace(uid);
    const promptReplaceWaiting = promptReplaceUntil != null && Date.now() <= promptReplaceUntil;
    if (promptReplaceWaiting && "text" in msg && typeof msg.text === "string") {
      const t = msg.text.trim();
      if (t.startsWith("/")) {
        deleteAwaitingGenerationPromptReplace(uid);
        return next();
      }
      if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
      deleteAwaitingGenerationPromptReplace(uid);
      if (/^сброс$/i.test(t) || t === "-" || /^default$/i.test(t)) {
        await prisma.contentConfig.update({
          where: { id: 1 },
          data: { lessonAnnounceGenerationSystemPrompt: null },
        });
        await ctx.reply("Промт сброшен к встроенному по умолчанию. Следующие вызовы /lesson_announce используют его.");
        return;
      }
      if (!t) {
        await ctx.reply("Пустое сообщение — промт не изменён. Повторите /lesson_announce_revise.");
        return;
      }
      await prisma.contentConfig.update({
        where: { id: 1 },
        data: { lessonAnnounceGenerationSystemPrompt: t },
      });
      await ctx.reply(
        `Промт сохранён (${t.length} символов). Новые анонсы (/lesson_announce) будут генерироваться с этой инструкцией. Текущий черновик в памяти не менялся — при необходимости соберите заново.`,
      );
      return;
    }

    const tmplInstUntil = getAwaitingTemplateInstruction(uid);
    const tmplInstWaiting = tmplInstUntil != null && Date.now() <= tmplInstUntil;
    if (tmplInstWaiting && "text" in msg && typeof msg.text === "string") {
      const t = msg.text.trim();
      if (t.startsWith("/")) {
        return next();
      }
      if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
      const s = getLessonAnnounceSession(uid);
      if (!s?.text.trim()) {
        deleteAwaitingTemplateInstruction(uid);
        await ctx.reply("Нет черновика текста. Сначала /lesson_announce.");
        return;
      }
      deleteAwaitingTemplateInstruction(uid);
      await runLessonTemplateImageEdit(ctx, env, prisma, uid, s, t);
      return;
    }

    const baseUntil = getAwaitingBaseImage(uid);
    const baseWaiting = baseUntil != null && Date.now() <= baseUntil;
    if (baseWaiting && "photo" in msg && msg.photo?.length) {
      if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
      const best = msg.photo[msg.photo.length - 1]!;
      try {
        const link = await ctx.telegram.getFileLink(best.file_id);
        const imgRes = await fetchTelegramFile(link, ctx.telegram.options.agent);
        if (!imgRes.ok) {
          deleteAwaitingBaseImage(uid);
          await ctx.reply(`Не удалось скачать фото (HTTP ${imgRes.status}). Попробуйте ещё раз.`);
          return;
        }
        const arr = await imgRes.arrayBuffer();
        const buf = Buffer.from(arr);
        if (buf.length < 32) {
          deleteAwaitingBaseImage(uid);
          await ctx.reply("Файл слишком мал — пришлите обычное изображение.");
          return;
        }
        const meta = await ctx.telegram.getFile(best.file_id);
        const fp = meta.file_path?.toLowerCase() ?? "";
        const mime = fp.endsWith(".png")
          ? "image/png"
          : fp.endsWith(".webp")
            ? "image/webp"
            : "image/jpeg";
        await prisma.contentConfig.update({
          where: { id: 1 },
          data: {
            lessonAnnounceBaseImage: buf,
            lessonAnnounceBaseImageMime: mime,
          },
        });
        deleteAwaitingBaseImage(uid);
        await ctx.reply(
          `Шаблон сохранён (${Math.round(buf.length / 1024)} КБ). Дальше: текст анонса /lesson_announce, затем /lesson_announce_picture_template с правками для картинки.`,
        );
      } catch (e) {
        deleteAwaitingBaseImage(uid);
        const err = e instanceof Error ? e.message : String(e);
        await ctx.reply(`Ошибка при сохранении шаблона: ${err}`);
      }
      return;
    }

    const draftUntil = getAwaitingDraft(uid);
    const draftWaiting = draftUntil != null && Date.now() <= draftUntil;
    if (draftWaiting && "text" in msg && typeof msg.text === "string") {
      const t = msg.text.trim();
      if (t.startsWith("/")) {
        return next();
      }
      if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
      deleteAwaitingDraft(uid);
      await generateFunAnnouncementFromDescription(ctx, env, prisma, uid, t);
      return;
    }

    const picUntil = getAwaitingPicture(uid);
    const picWaiting = picUntil != null && Date.now() <= picUntil;
    if (picWaiting && "photo" in msg && msg.photo?.length) {
      if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
      const s = getLessonAnnounceSession(uid);
      if (!s?.text.trim()) {
        deleteAwaitingPicture(uid);
        await ctx.reply("Черновик текста пропал. Сначала /lesson_announce.");
        return;
      }
      const best = msg.photo[msg.photo.length - 1]!;
      deleteAwaitingPicture(uid);
      s.fileId = best.file_id;
      s.at = Date.now();
      setLessonAnnounceSession(uid, s);
      await ctx.reply("Фото добавлено. Ниже — полный предпросмотр поста **в этом чате**. Отправка: /lesson_announce_send");
      await pushFullPreview(ctx, prisma, uid);
      return;
    }

    return next();
  });
}

async function generateFunAnnouncementFromDescription(
  ctx: Context,
  env: EnvShape,
  prisma: PrismaClient,
  uid: number,
  description: string,
): Promise<void> {
  if (!description.trim()) {
    await ctx.reply("Описание пустое. Попробуйте снова /lesson_announce.");
    return;
  }

  await ctx.reply("Пишу яркий весёлый анонс и формулировки для опроса…");

  const systemBase = await resolveGenerationSystemPrompt(prisma);
  const system = `${systemBase}\n\n${LESSON_ANNOUNCE_GENERATION_JSON_CONTRACT}`;

  const r = await runChatCompletion(aiKeys(env), {
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content:
          "Вот сухое описание от админа (все факты нужно сохранить в поле announcement):\n\n" +
          description.trim(),
      },
    ],
    max_tokens: 2400,
    temperature: 0.82,
  });

  if (!r.ok) {
    await ctx.reply(`Не получилось обратиться к нейросети: ${r.error}`);
    return;
  }

  const parsed = parseLessonAnnounceGenerationPayload(r.content);
  if (!parsed) {
    await ctx.reply(
      "Нейросеть вернула ответ не в том формате (нужен JSON: announcement, pollQuestion и pollOptions — **ровно два** варианта в pollOptions). " +
        "Попробуйте ещё раз: /lesson_announce с тем же или чуть другим описанием.",
    );
    return;
  }

  const s: LessonAnnounceSession = {
    text: parsed.announcement,
    pollQuestion: parsed.pollQuestion,
    pollOptions: parsed.pollOptions,
    at: Date.now(),
  };
  setLessonAnnounceSession(uid, s);
  await ctx.reply(
    "Черновик готов: текст поста и **уникальный** вопрос опроса придуманы нейросетью. Ниже — как это увидят в группе (включая опрос; в клубе опрос **неанонимный**).\n" +
      "Картинка: /lesson_announce_picture или шаблон /lesson_announce_base_image + /lesson_announce_picture_template.\n" +
      "Префлайт ещё раз: /lesson_announce_preflight. Промт стиля анонса: /lesson_announce_revise (к ответу всегда добавляется блок с форматом JSON).\n" +
      "В клуб: /lesson_announce_send. Полная замена — снова /lesson_announce с новым описанием.",
  );
  await pushFullPreview(ctx, prisma, uid);
}
