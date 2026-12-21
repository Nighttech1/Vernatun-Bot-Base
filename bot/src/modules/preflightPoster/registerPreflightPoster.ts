import { fetchClubMeeting, readQuestionFocus } from "./registerMeetingQuestions.js";
import { Markup, type Context, type Telegraf } from "telegraf";
import { Input } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../../env.js";
import type { AiEnvKeys } from "../../llm/keys.js";
import { requirePrivateCartelMember, resolveBotCreatorTelegramUserId } from "../../admin/cartelAuth.js";
import {
  formatPublishDestinationsHint,
  resolveAnnouncePublishDestinations,
} from "../shared/publishTargets.js";
import { getChatRoutingSnapshot } from "../../runtimeTracked.js";
import {
  extractBackgroundNumberFromBrief,
  generateAnnounceFromBrief,
  looksLikeAnnounceBrief,
  resolveAnnounceGenerationSystemPrompt,
} from "./generateAnnounce.js";
import { clearAwaitingAnnouncePromptReplace } from "./announcePromptAwait.js";
import { publishAnnounceApproved } from "./publishApproved.js";
import { transcribeScheduleVoice } from "../schedule/voice.js";
import { captureQuestionDirection, startMeetingDiscussionAfterPublish, type DiscussionOptions } from "./meetingDiscussion.js";
import { extractAnnouncementTopic } from "../broadcaster/announcementTopic.js";
import { renderAnnouncePoster } from "./renderAnnouncePoster.js";
import { generateSubscriptionAnnouncePhoto, usesSubscriptionAnnouncePhoto } from "./subscriptionPhoto.js";
import { renderAiAnnouncePhoto } from "./renderAiAnnouncePhoto.js";
import { canApproveAnnounceDraft, type AnnounceDraftState } from "./types.js";
import { reviewSubscriptionAnnouncePoster } from "./announcementDirector.js";
import { escapeHtml } from "../../telegram/format.js";
import { pickMod1BackgroundForAnnounce } from "../vocabRenderer/backgroundsCsv.js";
import { chunkTelegramText, planPhotoWithText } from "../shared/telegramLongCaption.js";
import {
  formatSheetEventPreviewPlain,
} from "./fetchAnnouncementSheet.js";

const CB_RECHECK = "pf_ann_recheck";
const REVIEW_WAIT_MS = 8 * 60_000;
type ReviewSource = { jobId: string; logo: import("./posterLogo.js").PosterLogoMetadata; revisionRemarks: string[] };
const reviewSources = new WeakMap<AnnounceDraftState, ReviewSource>();
const CB_AS_IS = "pf_ann_as_is";
const CB_REMARKS = "pf_ann_remarks";
const CB_APPROVE = "pf_ann_ok";
const CB_REGEN = "pf_ann_regen";
const CB_CANCEL = "pf_ann_cancel";

const draftsByAdmin = new Map<number, AnnounceDraftState>();
const awaitingBrief = new Map<number, NodeJS.Timeout>();
const backgroundAnnounceRuns = new Map<number, AbortController>();
const publishingByAdmin = new Set<number>();
const pendingMessageIds = new Map<number, number>();
const previewDestinations = new Map<number, { messageId: number; signature: string }>();

function isOwnPrivatePreview(ctx: Context, uid: number, messageId: number | undefined): boolean {
  const query = ctx.callbackQuery;
  return ctx.chat?.type === "private" && ctx.chat.id === uid && ctx.from?.id === uid &&
    Number.isSafeInteger(messageId) && !!query && "message" in query &&
    query.message?.chat.id === uid && query.message.message_id === messageId;
}

function destinationSignature(dest: ReturnType<typeof resolveAnnouncePublishDestinations>): string {
  return JSON.stringify({ channel: dest.channelId, chats: dest.chats.map(chat => chat.chatId).sort() });
}

function announceDraftStartedMessage(pending?: boolean): string {
  return pending
    ? "✍️ Сценарист готовит текст анонса. Затем создам AI-афишу по теме встречи, добавлю логотип и передам Арт-директору. Это может занять несколько минут."
    : "✅ Превью анонса отправлено выше — проверьте картинку и кнопки.";
}

const ANNOUNCE_BRIEF_WAIT_MS = 30 * 60 * 1000;

export function isAwaitingAnnounceBrief(uid: number): boolean {
  return awaitingBrief.has(uid);
}

export function clearAwaitingAnnounceBrief(uid: number): void {
  const t = awaitingBrief.get(uid);
  if (t) clearTimeout(t);
  awaitingBrief.delete(uid);
}

export function armAwaitingAnnounceBrief(uid: number): void {
  clearAwaitingAnnouncePromptReplace(uid);
  if (awaitingBrief.has(uid)) clearTimeout(awaitingBrief.get(uid)!);
  const t = setTimeout(() => awaitingBrief.delete(uid), ANNOUNCE_BRIEF_WAIT_MS);
  awaitingBrief.set(uid, t);
}

export function announceBriefPromptHtml(): string {
  return (
    "📊 Данные подтягиваются из Google Таблицы.\n\n" +
    "Нажмите «📋 Анонс» ещё раз или введите /draft_post — бот загрузит активную встречу и сгенерирует превью.\n\n" +
    "Вручную (если нужно): <code>суббота 13 июня 16:00, SunVolley ул. Радио 23/9, играем в волейбол, фон 9</code>"
  );
}

function sheetFetchErrorMessage(detail?: string): string {
  const base = detail?.trim() ?? "неизвестная ошибка";
  return `Не удалось загрузить данные из Google Таблицы: ${base}`;
}

/** Кнопка «📋 Анонс» и /draft_post без текста — brief из Google Таблицы → префлайт. */
export async function triggerAnnounceFromGoogleSheet(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
  uid: number,
  replyFn: (text: string, html?: boolean) => Promise<unknown>,
): Promise<void> {
  clearAwaitingAnnouncePromptReplace(uid);
  await replyFn("📊 Загружаю данные из Google Таблицы…");
  const fetched = await fetchClubMeeting(env.announceSheetWebAppUrl);
  if (!fetched.ok) {
    if (fetched.reason === "missing_fields" || fetched.reason === "stale_event") {
      await replyFn(fetched.detail ?? "В активной встрече не заполнены обязательные поля. Заполните их в Google Таблице; анонс не создан.");
      return;
    }
    if (fetched.reason === "not_found") {
      await replyFn("Нет будущих встреч с заполненной темой и корректной датой и временем в таблице.");
      return;
    }
    await replyFn(sheetFetchErrorMessage(fetched.detail), true);
    return;
  }

  await replyFn(
    `📋 Из таблицы:\n\n${formatSheetEventPreviewPlain(fetched.event)}\n\nГенерирую анонс…`,
  );
  const r = await runAnnounceDraftPipeline(bot, prisma, uid, aiKeys, env, fetched.brief, {
    sourceBrief: fetched.brief,
  });
  if (!r.ok) await replyFn(`Не получилось: ${escapeHtml(r.error)}`, true);
  else if (!r.pending) await replyFn(announceDraftStartedMessage()).catch(() => {});
}

type BriefCaptureBlockers = {
  announcePrompt?: (uid: number) => boolean;
  inviteDraft?: (uid: number) => boolean;
  vocabText?: (uid: number) => boolean;
  postPrompt?: (uid: number) => boolean;
  meetingReport?: (uid: number) => boolean;
};

let briefCaptureBlockers: BriefCaptureBlockers = {};

/** Подключить проверки «другой режим ввода» (из index.ts после регистрации модулей). */
export function setAnnounceBriefCaptureBlockers(blockers: BriefCaptureBlockers): void {
  briefCaptureBlockers = blockers;
}

function isBlockedByOtherCapture(uid: number): boolean {
  if (briefCaptureBlockers.announcePrompt?.(uid)) return true;
  if (briefCaptureBlockers.inviteDraft?.(uid)) return true;
  if (briefCaptureBlockers.vocabText?.(uid)) return true;
  if (briefCaptureBlockers.postPrompt?.(uid)) return true;
  if (briefCaptureBlockers.meetingReport?.(uid)) return true;
  return false;
}

async function processAnnounceBriefMessage(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
  uid: number,
  brief: string,
  replyFn: (text: string) => Promise<unknown>,
): Promise<void> {
  await replyFn("Генерирую анонс…");
  const r = await runAnnounceDraftPipeline(bot, prisma, uid, aiKeys, env, brief.trim());
  if (!r.ok) await replyFn(`Не получилось: ${escapeHtml(r.error)}`);
  else if (!r.pending) await replyFn(announceDraftStartedMessage()).catch(() => {});
}

type ReviewState = Pick<AnnounceDraftState, "generationProvider" | "artDirectorReview">;

// A completed review with comments needs a distinct, explicit admin decision.
// A missing, unavailable or inconsistent review never enables that action.
function approvalAction(state: ReviewState) {
  if (canApproveAnnounceDraft(state)) return CB_APPROVE;
  const review = state.artDirectorReview;
  if (review?.verdict === "remarks" && review.remarks.length > 0 &&
      review.remarks.every(note => note.trim())) return CB_AS_IS;
  return null;
}

function preflightKeyboard(state: ReviewState) {
  const action = approvalAction(state);
  const rows = [
    [Markup.button.callback("🔄 Перегенерировать", CB_REGEN)],
    [Markup.button.callback("❌ Отменить", CB_CANCEL)],
  ];
  if (action === CB_AS_IS) {
    rows.unshift(
      [Markup.button.callback("✅ Одобрить и отправить как есть", CB_AS_IS)],
      [Markup.button.callback("🎨 Замечания к афише (" + state.artDirectorReview!.remarks.length + ")", CB_REMARKS)],
    );
  } else if (action === CB_APPROVE) {
    rows.unshift([Markup.button.callback("✅ Одобрить и отправить", CB_APPROVE)]);
  } else if (state.artDirectorReview?.verdict === "unavailable") {
    rows.unshift([Markup.button.callback("🔍 Проверка не прошла · Повторить", CB_RECHECK)]);
  }
  return Markup.inlineKeyboard(rows);
}

export async function runAnnounceDraftPipeline(
  bot: Telegraf,
  prisma: PrismaClient,
  adminUserId: number,
  aiKeys: AiEnvKeys,
  env: EnvShape,
  brief: string,
  options?: { presetBgFilename?: string; bgNumber?: number | null; sourceBrief?: string; revisionRemarks?: string[] },
): Promise<{ ok: true; pending?: boolean } | { ok: false; error: string }> {
  if (publishingByAdmin.has(adminUserId)) return { ok: false, error: "Публикация уже выполняется. Дождитесь результата." };
  if (backgroundAnnounceRuns.has(adminUserId)) return { ok: false, error: "Ваш анонс уже создаётся. Дождитесь превью или отмените текущую генерацию." };
  draftsByAdmin.delete(adminUserId);
  previewDestinations.delete(adminUserId);
  if (!usesSubscriptionAnnouncePhoto()) {
    return buildAndSendAnnounceDraft(bot, prisma, adminUserId, aiKeys, env, brief, options);
  }
  // Image generation can exceed Telegraf's 90s handler timeout. Release polling now;
  // the bounded queue task sends the ordinary preflight when it actually finishes.
  const controller = new AbortController();
  backgroundAnnounceRuns.set(adminUserId, controller);
  let pendingMessageId: number;
  try {
    const pending = await bot.telegram.sendMessage(adminUserId, announceDraftStartedMessage(true),
      Markup.inlineKeyboard([[Markup.button.callback("❌ Отменить генерацию", CB_CANCEL)]]));
    pendingMessageId = pending.message_id;
    pendingMessageIds.set(adminUserId, pendingMessageId);
  } catch {
    backgroundAnnounceRuns.delete(adminUserId);
    return { ok: false, error: "Не удалось подтвердить запуск генерации в Telegram." };
  }
  const onStage = async (text: string) => {
    if (!controller.signal.aborted) await bot.telegram.editMessageText(adminUserId, pendingMessageId, undefined, text,
      Markup.inlineKeyboard([[Markup.button.callback("❌ Отменить генерацию", CB_CANCEL)]]));
  };
  void buildAndSendAnnounceDraft(bot, prisma, adminUserId, aiKeys, env, brief, options, controller.signal, onStage)
    .then(async result => {
      if (!controller.signal.aborted) await bot.telegram.editMessageText(adminUserId, pendingMessageId, undefined,
        result.ok
          ? "✅ Афиша и текст готовы — проверьте отдельное превью анонса."
          : `Не получилось: ${result.error}`,
        { reply_markup: { inline_keyboard: [] } }).catch(() => {});
    })
    .catch(async () => {
      if (!controller.signal.aborted) await bot.telegram.editMessageText(adminUserId, pendingMessageId, undefined,
        "Не удалось создать AI-анонс. Платный API не использовался.", { reply_markup: { inline_keyboard: [] } }).catch(() => {});
    })
    .finally(async () => {
      if (controller.signal.aborted) await bot.telegram.editMessageText(adminUserId, pendingMessageId, undefined,
        "❌ Генерация анонса отменена.", { reply_markup: { inline_keyboard: [] } }).catch(() => {});
      if (backgroundAnnounceRuns.get(adminUserId) === controller) {
        backgroundAnnounceRuns.delete(adminUserId);
        pendingMessageIds.delete(adminUserId);
      }
    });
  return { ok: true, pending: true };
}

async function buildAndSendAnnounceDraft(
  bot: Telegraf,
  prisma: PrismaClient,
  adminUserId: number,
  aiKeys: AiEnvKeys,
  env: EnvShape,
  brief: string,
  options?: { presetBgFilename?: string; bgNumber?: number | null; sourceBrief?: string; revisionRemarks?: string[] },
  signal?: AbortSignal,
  onStage?: (text: string) => Promise<void>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const subscriptionMode = usesSubscriptionAnnouncePhoto();
  const systemPrompt = await resolveAnnounceGenerationSystemPrompt(prisma);
  let gen;
  let img;
  let bgNumber: number | null = null;
  let bgFilename: string | undefined;
  let reviewSource: ReviewSource | undefined;
  let directorReview: AnnounceDraftState["artDirectorReview"];
  if (subscriptionMode) {
    const jobOptions = { signal, revisionRemarks: options?.revisionRemarks ?? [] };
    gen = await generateSubscriptionAnnouncePhoto(adminUserId, brief, systemPrompt, jobOptions);
    if (!gen.ok) return gen;
    img = await renderAiAnnouncePhoto(gen.photo, gen.data, gen.layoutId);
    if (!img.ok) return img;
    await onStage?.("🎨 Проверяю текст, дату и читаемость афиши…").catch(() => {});
    reviewSource = { jobId: gen.jobId, logo: img.logo, revisionRemarks: jobOptions.revisionRemarks };
    const reviewed = await reviewSubscriptionAnnouncePoster(gen.jobId, img.png, gen.data, img.logo, { ...jobOptions, timeoutMs: REVIEW_WAIT_MS });
    directorReview = reviewed.ok ? reviewed.review : { verdict: "unavailable", remarks: [reviewed.error] };
  } else {
    console.log("[preflightPoster] Генерация текста (LLM)…");
    gen = await generateAnnounceFromBrief(aiKeys, brief, systemPrompt);
    if (!gen.ok) return gen;
    bgNumber = options?.bgNumber ?? extractBackgroundNumberFromBrief(options?.sourceBrief ?? brief);
    const bgPick = await pickMod1BackgroundForAnnounce({
      backgroundNumber: bgNumber,
      presetFilename: bgNumber == null ? options?.presetBgFilename : undefined,
    });
    if (!bgPick.ok) return bgPick;
    bgFilename = bgPick.filename;
    img = await renderAnnouncePoster(gen.data, bgFilename);
  }
  if (!img.ok) return img;
  const keyboard = preflightKeyboard({
    generationProvider: subscriptionMode ? "codex-subscription" : undefined, artDirectorReview: directorReview,
  });
  const previewDestination = resolveAnnouncePublishDestinations(env, (await getChatRoutingSnapshot(prisma)).listenMode);
  const destHint = formatPublishDestinationsHint(previewDestination);
  const plan = planPhotoWithText(`${gen.data.post_text}\n\n📣 После одобрения — ${destHint}.`, {
    overflowPhotoCaption: "📋 Анонс встречи. Текст и кнопки ниже.",
  });

  try {
    if (signal?.aborted) return { ok: false, error: "Генерация анонса отменена." };
    let { message_id: controlId } = await bot.telegram.sendPhoto(
      adminUserId,
      Input.fromBuffer(img.png, subscriptionMode ? "announce-draft.png" : "announce-draft.jpg"),
      {
        caption: plan.mode === "caption" ? plan.caption : plan.photoCaption,
        ...(plan.mode === "caption" ? keyboard : {}),
      },
    );
    if (plan.mode === "split") {
      for (const [index, part] of plan.bodyParts.entries()) {
        if (signal?.aborted) break;
        const last = index === plan.bodyParts.length - 1;
        const message = await bot.telegram.sendMessage(adminUserId, part, last ? keyboard : {});
        controlId = message.message_id;
      }
    }
    if (signal?.aborted) {
      await bot.telegram.editMessageReplyMarkup(adminUserId, controlId, undefined, { inline_keyboard: [] }).catch(() => {});
      return { ok: false, error: "Генерация анонса отменена." };
    }
    draftsByAdmin.set(adminUserId, {
      kind: "announce",
      adminUserId,
      preflightMessageId: controlId,
      postText: gen.data.post_text,
      imagePng: img.png,
      fields: gen.data,
      sourceBrief: options?.sourceBrief ?? brief,
      bgNumber,
      bgFilename,
      generationProvider: subscriptionMode ? "codex-subscription" : undefined,
      artDirectorReview: directorReview,
    });
    if (reviewSource && directorReview?.verdict === "unavailable") reviewSources.set(draftsByAdmin.get(adminUserId)!, reviewSource);
    previewDestinations.set(adminUserId, { messageId: controlId, signature: destinationSignature(previewDestination) });
    console.log("[preflightPoster] Префлайт отправлен админу", adminUserId);
    return { ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `Не удалось отправить префлайт: ${msg}` };
  }
}

/** A casual creator conversation must not spend an image-generation request. */
export function hasExplicitCreatorAnnounceIntent(text: string): boolean {
  const source = text.trim();
  const normalized = source.replace(/[,—–]/g, " ").replace(/\s+/g, " ");
  if (/^(?:пожалуйста\s+)?(?:не\s|без\s|как\s|когда\s|где\s|почему\s|что\s|зачем\s|сколько\s|подскажи\s|скажи\s|объясни\s)/iu.test(normalized)) return false;
  if (/(?:^|\n)\s*(?:Тема|Анонс|Афиша|Постер)\s*:/iu.test(source)) return true;
  return /^(?:пожалуйста\s+)?(?:сделай|создай|подготовь|сгенерируй|напиши|собери|нужен|нужна|нужно|нужны)\s+(?:(?:мне|нам|пожалуйста|новый|новую|красивый|красивую|этот|эту|наш|нашу|свежий|свежую|короткий|короткую)\s+){0,4}(?:анонс(?:а|ы)?|афиш(?:а|у|ы)?|постер(?:а|ы)?)(?=$|[\s:;.!?])/iu.test(normalized);
}

/** Перехват текста анонса (после кнопки «Анонс» или похожее описание без команды). */
export function registerAwaitingAnnounceBriefCapture(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
): void {
  bot.use(async (ctx, next) => {
    const uid = ctx.from?.id;
    if (await captureQuestionDirection(ctx,resolveBotCreatorTelegramUserId(env),{
      transcribe: voice=>transcribeScheduleVoice(ctx.telegram,voice,aiKeys,env.telegramProxyUrl),
    })) return;
    const msg = ctx.message;
    if (!uid || !msg || !("text" in msg) || ctx.chat?.type !== "private") return next();

    const text = msg.text.trim();
    if (text.startsWith("/")) {
      if (awaitingBrief.has(uid)) clearAwaitingAnnounceBrief(uid);
      return next();
    }

    const armed = awaitingBrief.has(uid);
    const looksLike = looksLikeAnnounceBrief(text);
    const blocked = isBlockedByOtherCapture(uid);
    const creatorIntent = uid !== resolveBotCreatorTelegramUserId(env) || hasExplicitCreatorAnnounceIntent(text);
    const heuristic = !armed && looksLike && !blocked && creatorIntent;

    if (!armed && !heuristic) return next();

    if (!armed && isBlockedByOtherCapture(uid)) return next();

    if (armed) clearAwaitingAnnounceBrief(uid);

    const ok = await requirePrivateCartelMember(ctx, prisma, env);
    if (!ok) return;

    await processAnnounceBriefMessage(bot, prisma, env, aiKeys, uid, text, async (line) => {
      if (line.startsWith("Не получилось:")) {
        await ctx.reply(line, { parse_mode: "HTML" });
      } else {
        await ctx.reply(line);
      }
    });
  });
}

export function registerPreflightPoster(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
  discussionOptions?: DiscussionOptions,
): void {
  bot.command("draft_post", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from!.id;
    const msg = ctx.message;
    let brief = "";
    if (msg && "text" in msg) {
      // Keep structured field line breaks: the writer locks the exact Тема: line.
      brief = msg.text.replace(/^\/draft_post(?:@[A-Za-z0-9_]+)?(?=\s|$)/i, "").trim();
    }
    if (brief.length < 10) {
      await triggerAnnounceFromGoogleSheet(bot, prisma, env, aiKeys, uid, async (line, html) => {
        if (html) await ctx.reply(line, { parse_mode: "HTML" });
        else await ctx.reply(line);
      });
      return;
    }
    await ctx.reply("Генерирую анонс (нейросеть + картинка)…");
    const r = await runAnnounceDraftPipeline(bot, prisma, uid, aiKeys, env, brief);
    if (!r.ok) await ctx.reply(`Не получилось: ${escapeHtml(r.error)}`, { parse_mode: "HTML" });
    else if (!r.pending) await ctx.reply(announceDraftStartedMessage()).catch(() => {});
  });

  bot.action(CB_REMARKS, async (ctx) => {
    const uid = ctx.from?.id;
    if (!uid) return;
    const draft = draftsByAdmin.get(uid);
    if (!draft || !isOwnPrivatePreview(ctx, uid, draft.preflightMessageId) || approvalAction(draft) !== CB_AS_IS) {
      await ctx.answerCbQuery("Превью устарело").catch(() => {});
      return;
    }
    if (!(await requirePrivateCartelMember(ctx, prisma, env)) || draftsByAdmin.get(uid) !== draft) return;
    await ctx.answerCbQuery().catch(() => {});
    const notes = draft.artDirectorReview!.remarks.map(note => "• " + note).join("\n");
    for (const part of chunkTelegramText("🎨 Замечания к афише. Их увидите только вы.\n\n" + notes)) {
      await ctx.reply(part, { reply_parameters: { message_id: draft.preflightMessageId } });
    }
  });

  // Bind each callback to its matching verdict, including on a rechecked poster.
  for (const action of [CB_APPROVE, CB_AS_IS]) bot.action(action, async (ctx) => {
    const uid = ctx.from?.id;
    if (!uid) return;
    if (publishingByAdmin.has(uid)) {
      await ctx.answerCbQuery("Публикация уже выполняется").catch(() => {});
      return;
    }
    const d = draftsByAdmin.get(uid);
    if (!d || !isOwnPrivatePreview(ctx, uid, d.preflightMessageId)) {
      await ctx.answerCbQuery("Черновик устарел — снова /draft_post").catch(() => {});
      return;
    }
    if (approvalAction(d) !== action) {
      await ctx.answerCbQuery("Используйте актуальные кнопки под анонсом").catch(() => {});
      return;
    }
    const approvedAt=new Date().toISOString();
    publishingByAdmin.add(uid);
    try {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    if (draftsByAdmin.get(uid) !== d) return;
    backgroundAnnounceRuns.get(uid)?.abort();
    await ctx.answerCbQuery("Публикую…").catch(() => {});
    const routing = await getChatRoutingSnapshot(prisma);
    const scope = previewDestinations.get(uid);
    if (!scope || scope.messageId !== d.preflightMessageId || scope.signature !== destinationSignature(resolveAnnouncePublishDestinations(env, routing.listenMode))) {
      await ctx.reply("Получатели изменились после превью. Создайте новое превью и проверьте, куда уйдёт анонс — ничего не опубликовано.");
      return;
    }
    const pub = await publishAnnounceApproved(
      ctx.telegram,
      env,
      routing.listenMode,
      d.postText,
      d.imagePng,
      extractAnnouncementTopic(d.sourceBrief), approvedAt,
    );
    if (draftsByAdmin.get(uid) === d) { draftsByAdmin.delete(uid); previewDestinations.delete(uid); }
    if (!pub.ok) {
      await ctx.reply(`Ошибка публикации: ${pub.error}\n\nПолная публикация не подтверждена: часть сообщений могла отправиться. Автоматически повторно пост не отправляю.`);
      return;
    }
    let okNote =
      pub.warnings != null && pub.warnings.length > 0
        ? `✅ Опубликовано в ${pub.sent} из целей.\n\n⚠️ ${pub.warnings}`
        : "✅ Пост успешно опубликован.";
    if (!pub.testOnly) {
      const topic = extractAnnouncementTopic(d.sourceBrief) ?? extractAnnouncementTopic(d.postText) ?? d.fields.title.trim();
      try {
        const reviewerId = resolveBotCreatorTelegramUserId(env);
        if (!reviewerId) throw Error("missing_question_owner");
        const date=d.sourceBrief?.match(/^Дата:[ \t]*(.+)$/imu)?.[1]?.trim() ?? "";
        const time=d.sourceBrief?.match(/^Время:[ \t]*(.+)$/imu)?.[1]?.trim() ?? "";
        const dispatch = await startMeetingDiscussionAfterPublish(bot.telegram, uid, d.preflightMessageId, topic, pub, {
          ...discussionOptions,reviewerId,readFocus:discussionOptions?.readFocus ?? (t=>readQuestionFocus(t,date,time)),
        });
        if (dispatch.started) {
          okNote += "\n🗣 Готовлю личное превью для создателя клуба. Вопросы уйдут в чат админов только после отдельного одобрения.";
        } else if (dispatch.reason !== "duplicate") {
          okNote += "\n⚠️ Не удалось определить тему для вопросов.";
        }
      } catch {
        okNote += "\n⚠️ Не удалось запустить подготовку вопросов. Анонс уже опубликован.";
      }
    }
    const message = ctx.callbackQuery.message;
    const edit = message && "text" in message ? ctx.editMessageText(okNote) : ctx.editMessageCaption(okNote);
    await edit.catch(() => ctx.reply(okNote));
    } finally {
      publishingByAdmin.delete(uid);
    }
  });

  bot.action(CB_RECHECK, async (ctx) => {
    const uid = ctx.from?.id;
    if (!uid) return;
    const draft = draftsByAdmin.get(uid);
    const source = draft && reviewSources.get(draft);
    if (!draft || !source || draft.artDirectorReview?.verdict !== "unavailable" ||
        !isOwnPrivatePreview(ctx, uid, draft.preflightMessageId)) {
      await ctx.answerCbQuery("Превью устарело или уже проверено").catch(() => {});
      return;
    }
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    if (draftsByAdmin.get(uid) !== draft || backgroundAnnounceRuns.has(uid) ||
        publishingByAdmin.has(uid) || !reviewSources.has(draft)) {
      await ctx.answerCbQuery("Проверка уже запущена или завершена").catch(() => {});
      return;
    }
    const controller = new AbortController();
    backgroundAnnounceRuns.set(uid, controller);
    await ctx.answerCbQuery("Проверяю готовую афишу без новой генерации").catch(() => {});
    const current = () => !controller.signal.aborted && draftsByAdmin.get(uid) === draft;
    // Do not hold the Telegraf handler open during a model call.
    void reviewSubscriptionAnnouncePoster(source.jobId, draft.imagePng, draft.fields, source.logo,
      { signal: controller.signal, revisionRemarks: source.revisionRemarks, timeoutMs: REVIEW_WAIT_MS })
      .then(async result => {
        if (!current()) return;
        if (!result.ok) {
          await ctx.reply(result.error + " Повторная проверка доступна на исходном превью.");
          return;
        }
        const keyboard = preflightKeyboard({ generationProvider: "codex-subscription", artDirectorReview: result.review });
        await bot.telegram.editMessageReplyMarkup(uid, draft.preflightMessageId, undefined, keyboard.reply_markup);
        if (!current()) {
          await bot.telegram.editMessageReplyMarkup(uid, draft.preflightMessageId, undefined, { inline_keyboard: [] }).catch(() => {});
          return;
        }
        draft.artDirectorReview = result.review;
        reviewSources.delete(draft);
        await ctx.reply(result.review.verdict === "approve" ? "Афиша прошла проверку. Подтвердите публикацию на исходном превью." :
          "Есть замечания. На исходном превью можно посмотреть их, одобрить анонс как есть или перегенерировать афишу.",
          { reply_parameters: { message_id: draft.preflightMessageId } });
      }).catch(async () => {
        if (current()) await ctx.reply("Не удалось обновить результат проверки. Ничего не опубликовано.").catch(() => {});
      }).finally(() => {
        if (backgroundAnnounceRuns.get(uid) === controller) backgroundAnnounceRuns.delete(uid);
      });
  });

  bot.action(CB_REGEN, async (ctx) => {
    const uid = ctx.from?.id;
    if (!uid) return;
    const d = draftsByAdmin.get(uid);
    if (publishingByAdmin.has(uid) || !d || !isOwnPrivatePreview(ctx, uid, d.preflightMessageId)) {
      await ctx.answerCbQuery("Превью устарело или публикация уже выполняется").catch(() => {});
      return;
    }
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    if (draftsByAdmin.get(uid) !== d) return;
    await ctx.answerCbQuery("Перегенерация…").catch(() => {});
    const brief = d?.sourceBrief?.trim()
      ? d.sourceBrief
      : d
        ? `Тема: ${d.fields.title}\nДата: ${d.fields.date}\nВремя: ${d.fields.time}\nМесто: ${d.fields.location}\n${d.fields.subtitle}\nПодпись внизу постера: ${d.fields.footer}`
        : "";
    const r = await runAnnounceDraftPipeline(bot, prisma, uid, aiKeys, env, brief, {
      sourceBrief: d?.sourceBrief ?? brief,
      bgNumber: d?.bgNumber ?? extractBackgroundNumberFromBrief(brief),
      revisionRemarks: d.artDirectorReview?.verdict === "remarks" ? d.artDirectorReview.remarks : undefined,
    });
    if (!r.ok) await ctx.reply(`Перегенерация не удалась: ${r.error}`);
  });

  bot.action(CB_CANCEL, async (ctx) => {
    const uid = ctx.from?.id;
    if (!uid) return;
    const draft = draftsByAdmin.get(uid);
    const pendingId = pendingMessageIds.get(uid);
    if (publishingByAdmin.has(uid) || (!isOwnPrivatePreview(ctx, uid, draft?.preflightMessageId) && !isOwnPrivatePreview(ctx, uid, pendingId))) {
      await ctx.answerCbQuery("Превью устарело или публикация уже выполняется").catch(() => {});
      return;
    }
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const sameDraft = draft != null && draftsByAdmin.get(uid) === draft && isOwnPrivatePreview(ctx, uid, draft.preflightMessageId);
    const samePending = pendingId != null && pendingMessageIds.get(uid) === pendingId && isOwnPrivatePreview(ctx, uid, pendingId);
    if (publishingByAdmin.has(uid) || (!sameDraft && !samePending)) return;
    backgroundAnnounceRuns.get(uid)?.abort();
    draftsByAdmin.delete(uid);
    previewDestinations.delete(uid);
    await ctx.answerCbQuery("Отменено").catch(() => {});
    const message = ctx.callbackQuery.message;
    const note = samePending ? "❌ Генерация анонса отменена." : "❌ Черновик отменён.";
    const edit = message && "text" in message ? ctx.editMessageText(note) : ctx.editMessageCaption(note);
    await edit.catch(() => ctx.reply(note));
  });
}
