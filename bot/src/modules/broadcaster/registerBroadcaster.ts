import { upcomingGuestLists, calendarReport, nextInvite, registerCalendarAdmin } from "../calendar/organizer.js";
import { miniAppUrl } from "../calendar/url.js";
import { BookingError, changeBooking, refreshCalendar } from "../calendar/service.js";
import { prisma as calendarDb } from "../../db.js";
import { Input, Markup, type Context, type Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../../env.js";
import { isCartelMember, resolveBotCreatorTelegramUserId } from "../../admin/cartelAuth.js";
import { upsertUserFromTelegram } from "../../userSync.js";
import {
  CB_INVITE_ANNOUNCE_PAY_CHOICE,
  CB_INVITE_AUDIENCE_ALL,
  CB_INVITE_AUDIENCE_CREATOR,
  CB_INVITE_LAST_ANNOUNCE,
  CB_INVITE_MEETING,
  CB_INVITE_SEND_FREE,
  CB_INVITE_SEND_PAID,
  CB_INVITE_STATS,
  CB_INVITE_FAMILY_BASE,
  CB_INVITE_USE_LAST_ANNOUNCE,
  CB_JOIN_FAMILY,
  cartelQuickInlineKeyboard,
  inviteAnnouncePayModeKeyboard,
  publicFamilyInlineKeyboard,
} from "../../help/familyMenu.js";
import { readLessonAnnounceReady } from "../../content/lessonAnnounceCache.js";
import { sendLessonAnnounceAttendancePoll } from "../../content/lessonAnnounceAttendancePoll.js";
import { isBroadcasterAdmin } from "./broadcasterAdmin.js";
import { buildFamilyCheckinBaseMessages } from "./familyCheckinBase.js";
import { getBroadcastResponse, recordBroadcastResponse } from "./broadcastStatsCsv.js";
import { buildInviteStatsMessages } from "./inviteStatsReport.js";
import { registerInvitePoll, lookupInvitePoll } from "./invitePollRegistry.js";
import { withTimeout } from "./withTimeout.js";
import {
  formatInviteAudienceModeRu,
  getInviteAudienceMode,
  setInviteAudienceMode,
} from "./inviteAudienceMode.js";
import { listInviteRecipients } from "./inviteRecipients.js";
import {
  getLatestInviteBroadcastMeta,
  setLatestInviteBroadcastId,
} from "./latestInviteBroadcast.js";
import { loadLastMeetingAnnounce } from "./lastMeetingAnnounce.js";
import { trySendCatchUpInviteToNewMember } from "./catchUpInvite.js";
import { buildPersonalInviteCaption } from "./inviteCaption.js";
import { captureInviteContent } from "./inviteContentFingerprint.js";
import { checkInviteMeetingFreshness, inviteMeetingFreshnessMessage } from "./inviteMeetingFreshness.js";
import { chunkTelegramText, planPhotoWithText } from "../shared/telegramLongCaption.js";
import {
  CB_INVITE_PAID_DONE_PREFIX,
  INVITE_MEETING_POLL_OPTIONS,
  INVITE_MEETING_POLL_QUESTION,
  INVITE_NO_CONFIRM_TEXT,
  INVITE_PAID_DONE_BUTTON_TEXT,
  INVITE_PAYMENT_INSTRUCTIONS_TEXT,
  INVITE_YES_CONFIRM_TEXT,
  invitePaidDoneCallbackData,
  parseInvitePaidDoneBroadcastId,
} from "./registerBroadcaster.constants.js";
import { GUEST_PRIVATE_ACCESS_DENIED } from "./guestAccess.js";
import {
  countCheckinUsers,
  ensureUsersCsv,
  listCheckinUsers,
  upsertCheckinUser,
  type CheckinUser,
} from "./usersCsv.js";

export {
  INVITE_MEETING_POLL_OPTIONS,
  INVITE_MEETING_POLL_QUESTION,
  INVITE_PAYMENT_INSTRUCTIONS_TEXT,
  INVITE_YES_CONFIRM_TEXT,
} from "./registerBroadcaster.constants.js";

export const CHECKIN_START_TEXT_ARMENIAN =
  "Շնորհավորում եմ, դու այժմ ընտանիքի անդամ ես։ Հետևիր մեր Telegram ալիքում հանդիպումների մասին հայտարարություններին։";

export const CHECKIN_START_TEXT_RUSSIAN =
  "Поздравляю, теперь ты член семьи! Следи за объявлениями о встречах в нашем Telegram-канале.";

/** Одно сообщение: армянский текст и сразу русский перевод. */
export const CHECKIN_START_TEXT = `${CHECKIN_START_TEXT_ARMENIAN}\n\n${CHECKIN_START_TEXT_RUSSIAN}`;

export const CB_INVITE_SEND_ALL = "invite_send_all";
export const CB_INVITE_CANCEL = "invite_cancel";

const INVITE_SEND_DELAY_MS = 100;
const INVITE_DRAFT_WAIT_MS = 30 * 60 * 1000;

type InviteDraft = {
  adminUserId: number;
  photoFileId: string;
  localImagePath?: string;
  photoBytes?: Buffer;
  sourceFingerprint?: string;
  announceText: string;
  /** Платный вход на эту рассылку. */
  requiresPayment: boolean;
  previewMessageId?: number;
  approvedAudience?: Awaited<ReturnType<typeof getInviteAudienceMode>>;
  calendarSourceId?: string;
  approvedRecipients?: CheckinUser[];
};

/** Что делать после выбора «с оплатой / без»: последний анонс или ручное фото. */
type PendingInviteIntent = "last_announce" | "meeting_photo";
const pendingInviteIntent = new Map<number, PendingInviteIntent>();

function draftHasPhoto(draft: InviteDraft): boolean {
  return Boolean(draft.photoFileId || draft.photoBytes?.length || draft.localImagePath);
}

function invitePhotoPayload(draft: InviteDraft): string | ReturnType<typeof Input.fromBuffer> {
  if (draft.photoFileId) return draft.photoFileId;
  if (draft.photoBytes?.length) return Input.fromBuffer(draft.photoBytes, "announce.png");
  if (draft.localImagePath) return Input.fromLocalFile(draft.localImagePath);
  throw new Error("invite draft has no photo");
}

const inviteDrafts = new Map<number, InviteDraft>();
const inviteDraftTimeouts = new Map<number, NodeJS.Timeout>();

export function hasActiveInviteDraft(uid: number): boolean {
  return inviteDrafts.has(uid);
}

function isTelegramSendBlockedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const resp = (err as { response?: { error_code?: number; description?: string } }).response;
  if (!resp) return false;
  if (resp.error_code === 403) return true;
  if (resp.error_code === 400 && /blocked|deactivated|chat not found/i.test(resp.description ?? "")) {
    return true;
  }
  return false;
}

function formatConversionPercent(checkins: number, channelMembers: number): string {
  if (channelMembers <= 0) return "—";
  const pct = (checkins / channelMembers) * 100;
  return `${pct.toFixed(1)}%`;
}

function invitePreviewKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("✅ Отправить всем", CB_INVITE_SEND_ALL)],
    [Markup.button.callback("❌ Отменить", CB_INVITE_CANCEL)],
  ]);
}

function invitePaidDoneKeyboard(broadcastId: string) {
  return Markup.inlineKeyboard([
    [Markup.button.callback(INVITE_PAID_DONE_BUTTON_TEXT, invitePaidDoneCallbackData(broadcastId))],
  ]);
}

function clearInviteDraft(uid: number): void {
  const t = inviteDraftTimeouts.get(uid);
  if (t) clearTimeout(t);
  inviteDraftTimeouts.delete(uid);
  inviteDrafts.delete(uid);
}

function isCurrentInvitePreview(ctx: Context, draft: InviteDraft): boolean {
  const query = ctx.callbackQuery;
  return ctx.chat?.type === "private" && ctx.chat.id === draft.adminUserId && ctx.from?.id === draft.adminUserId &&
    !!query && "message" in query && query.message?.chat.id === draft.adminUserId &&
    Number.isSafeInteger(draft.previewMessageId) && query.message?.message_id === draft.previewMessageId;
}

function touchInviteDraftTimeout(uid: number): void {
  const prev = inviteDraftTimeouts.get(uid);
  if (prev) clearTimeout(prev);
  const t = setTimeout(() => {
    inviteDrafts.delete(uid);
    inviteDraftTimeouts.delete(uid);
  }, INVITE_DRAFT_WAIT_MS);
  inviteDraftTimeouts.set(uid, t);
}

async function privateMenuKeyboard(prisma: PrismaClient, env: EnvShape, uid: number) {
  if (await isCartelMember(prisma, env, uid)) {
    return cartelQuickInlineKeyboard({ meetingQuestions: uid === resolveBotCreatorTelegramUserId(env) });
  }
  return publicFamilyInlineKeyboard();
}

export const CHECKIN_NEW_FOLLOWUP_TEXT = "Вы записаны в базу семьи.";
export const CHECKIN_RETURNING_TEXT = "Вы уже в базе семьи — рады видеть снова!";

/** Какие сообщения отправить после upsert в users.csv. */
export function resolveFamilyCheckinReplies(isNew: boolean): {
  sendCongratulations: boolean;
  userText: string;
} {
  if (isNew) {
    return { sendCongratulations: true, userText: CHECKIN_NEW_FOLLOWUP_TEXT };
  }
  return { sendCongratulations: false, userText: CHECKIN_RETURNING_TEXT };
}

async function performFamilyCheckin(
  ctx: Context,
  prisma: PrismaClient,
  env: EnvShape,
): Promise<void> {
  const from = ctx.from;
  if (!from || from.is_bot || ctx.chat?.type !== "private") return;

  try {
    const isNew = await upsertCheckinUser(from.id, {
      username: from.username,
      firstName: from.first_name,
    });
    await upsertUserFromTelegram(prisma, from);
    const keyboard = await privateMenuKeyboard(prisma, env, from.id);
    const { sendCongratulations, userText } = resolveFamilyCheckinReplies(isNew);

    if (sendCongratulations) {
      await ctx.reply(CHECKIN_START_TEXT, Markup.removeKeyboard());
      await ctx.reply(userText, keyboard);
      const user: CheckinUser = {
        userId: from.id,
        username: from.username ?? "",
        firstName: from.first_name ?? "",
        joinedDate: new Date().toISOString(),
      };
      await trySendCatchUpInviteToNewMember(ctx.telegram, user, env);
    } else {
      await ctx.reply(userText, keyboard);
    }
  } catch (e) {
    console.error("[broadcaster] checkin:", e);
    await ctx.reply("Не удалось сохранить чекин. Попробуйте позже.").catch(() => {});
  }
}

export async function sendFamilyCheckinBaseReply(ctx: Context): Promise<void> {
  const parts = await buildFamilyCheckinBaseMessages();
  for (const body of parts) {
    await ctx.reply(body, { parse_mode: "HTML" });
  }
}

export async function sendInviteStatsReply(
  ctx: Context,
  env: EnvShape,
  opts?: { title?: string },
): Promise<void> {
  await ctx.reply("⏳ Собираю статистику…").catch(() => {});

  try {
    const usersInDb = await countCheckinUsers();
    const title = opts?.title ?? "📊 Статистика приглашённых";
    const usersById = new Map((await listCheckinUsers()).map((u) => [u.userId, u]));

    let familyHeader =
      `<b>База семьи</b>\n` + `✅ Чекинов в боте: ${usersInDb}`;

    const channelId = env.telegramChannelId;
    if (!channelId) {
      familyHeader +=
        `\n\n⚠️ TELEGRAM_CHANNEL_ID не задан — число подписчиков канала недоступно.`;
    } else {
      try {
        const usersInChannel = await withTimeout(
          ctx.telegram.getChatMembersCount(channelId),
          5000,
          "getChatMembersCount",
        );
        const conversion = formatConversionPercent(usersInDb, usersInChannel);
        familyHeader +=
          `\n👥 В канале: ${usersInChannel}\n` + `Конверсия: ${conversion}`;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        familyHeader += `\n\n⚠️ Не удалось получить число подписчиков канала: ${msg}`;
      }
    }

    if (miniAppUrl()) {
      try {
        const sync = await refreshCalendar(calendarDb);
        if (sync.stale) await ctx.reply("Расписание временно недоступно. Списки по сохранённым встречам.");
        for (const part of await upcomingGuestLists(calendarDb)) await ctx.reply(part);
      } catch {
        await ctx.reply("Списки записавшихся временно недоступны.");
      }
      await calendarReport(ctx, calendarDb).catch(() => ctx.reply("Отчёт афиши временно недоступен."));
    }
    const parts = await buildInviteStatsMessages({
      title,
      familyHeader,
      usersById,
      checkinsInDb: usersInDb,
    });
    for (const body of parts) {
      try {
        await ctx.reply(body, { parse_mode: "HTML" });
      } catch {
        await ctx.reply(body).catch(() => {});
      }
    }
  } catch (e) {
    console.error("[invite-stats]", e);
    await ctx
      .reply("Не удалось собрать статистику. Попробуйте ещё раз через минуту.")
      .catch(() => {});
  }
}

function buildPersonalInviteCaptionForUser(user: CheckinUser, announceText: string): string {
  return buildPersonalInviteCaption(user, announceText);
}

async function runInviteMeetingCampaign(
  bot: Telegraf,
  ctx: Context,
  draft: InviteDraft,
): Promise<void> {
  const from = ctx.from;
  if (!from) return;

  const audienceMode = draft.approvedAudience;
  const recipients = draft.approvedRecipients;
  if (!audienceMode || !recipients || !draft.sourceFingerprint) throw new Error("Invitation preview has no approved content/audience");
  const freshness = checkInviteMeetingFreshness(draft.announceText);
  if (!freshness.ok) {
    await ctx.reply(inviteMeetingFreshnessMessage(freshness.reason));
    return;
  }
  const meetingDateYmd = freshness.meetingDateYmd;

  const broadcastId = Date.now().toString(36);
  if (draft.calendarSourceId && audienceMode === "all") {
    const fresh = await refreshCalendar(calendarDb, true);
    const active = await calendarDb.event.findUnique({ where: { sourceId: draft.calendarSourceId } });
    const moscowDay = active && new Date(active.startAt.getTime()+10800000).toISOString().slice(0,10);
    if (fresh.stale || !active || moscowDay !== meetingDateYmd) throw new Error("Calendar event no longer matches invite");
    const bound = await calendarDb.event.updateMany({ where: { id: active.id, broadcastId: null, bookingClosed: false,
      startAt: { equals: active.startAt, gt: new Date() }, status: "published" }, data: { broadcastId,
      ...(draft.requiresPayment ? { price: 40000, feeMode: "transfer" } : {}) } });
    if (!bound.count) throw new Error("Calendar event unavailable or already linked");
  }
  const audienceLabel = formatInviteAudienceModeRu(audienceMode);
  await ctx.reply(
    `📤 Отправляю приглашение ${recipients.length} человек(ам)…\n` +
      `Аудитория ЛС: <b>${audienceLabel}</b>` +
      (audienceMode === "all" ? "\n(включая вас для проверки)" : "\n(тест: только создатель из .env)") +
      (draft.requiresPayment ? "\n💳 Режим: <b>с оплатой (400 ₽)</b>" : "\n🆓 Режим: без оплаты"),
    { parse_mode: "HTML" },
  );

  let delivered = 0;
  let failed = 0;
  const failSamples: string[] = [];

  for (const user of recipients) {
    const caption = buildPersonalInviteCaptionForUser(user, draft.announceText);
    const plan = planPhotoWithText(caption);

    try {
      if (plan.mode === "caption") {
        await bot.telegram.sendPhoto(user.userId, invitePhotoPayload(draft), { caption: plan.caption });
      } else {
        await bot.telegram.sendPhoto(user.userId, invitePhotoPayload(draft), {
          caption: plan.photoCaption,
        });
        for (const part of plan.bodyParts) {
          await bot.telegram.sendMessage(user.userId, part);
        }
      }
      delivered++;
      console.log(`[broadcaster] invite photo sent user_id=${user.userId}`);

      try {
        const poll = await sendLessonAnnounceAttendancePoll(
          bot.telegram,
          user.userId,
          INVITE_MEETING_POLL_QUESTION,
          INVITE_MEETING_POLL_OPTIONS,
        );
        if (poll.poll?.id) {
          await registerInvitePoll(poll.poll.id, {
            broadcastId,
            userId: user.userId,
            link: draft.announceText.slice(0, 200),
            requiresPayment: draft.requiresPayment,
          });
        }
      } catch (pollErr) {
        console.warn(`[broadcaster] invite poll failed user_id=${user.userId}:`, pollErr);
      }
    } catch (e) {
      failed++;
      const msg = e instanceof Error ? e.message : String(e);
      if (failSamples.length < 3) failSamples.push(`${user.userId}: ${msg}`);
      if (isTelegramSendBlockedError(e)) {
        console.warn(`[broadcaster] invite blocked user_id=${user.userId}`);
      } else {
        console.warn(`[broadcaster] invite failed user_id=${user.userId}:`, e);
      }
    }
    await new Promise((r) => setTimeout(r, INVITE_SEND_DELAY_MS));
  }

  await setLatestInviteBroadcastId(broadcastId, {
    deliveredCount: delivered,
    meetingDateYmd,
    requiresPayment: draft.requiresPayment,
    audienceMode,
    recipientUserIds: recipients.map((u) => u.userId),
    sourceFingerprint: draft.sourceFingerprint,
  });

  let report = `✅ Рассылка завершена.\nДоставлено: ${delivered}\nНе доставлено: ${failed}`;
  if (failSamples.length) {
    report += `\n\nПримеры ошибок:\n${failSamples.join("\n")}`;
  }
  await ctx.reply(report);
}

async function showInvitePreview(ctx: Context, draft: InviteDraft, env: EnvShape): Promise<void> {
  const initialFreshness = checkInviteMeetingFreshness(draft.announceText);
  if (!initialFreshness.ok) {
    clearInviteDraft(draft.adminUserId);
    await ctx.reply(inviteMeetingFreshnessMessage(initialFreshness.reason));
    return;
  }
  const captured = await captureInviteContent(draft);
  Object.assign(draft, captured);
  delete draft.localImagePath;
  const recipientSample =
    `Բարև, @username ❤️ Лови анонс нашей встречи!\n\n${draft.announceText}`;
  const payNote = draft.requiresPayment
    ? `\n💳 После «приду» — реквизиты оплаты (${INVITE_PAYMENT_INSTRUCTIONS_TEXT.slice(0, 80)}…)\n`
    : "\n🆓 Без оплаты — сразу подтверждение явки.\n";
  const audienceMode = await getInviteAudienceMode();
  const recipients = await listInviteRecipients(draft.adminUserId, { username: ctx.from?.username, firstName: ctx.from?.first_name }, { mode: audienceMode, env });
  const audienceNote = `\n📬 Аудитория этого превью: <b>${formatInviteAudienceModeRu(audienceMode)}</b>, получателей: ${recipients.length}. При изменении аудитории потребуется новое превью.\n`;
  draft.calendarSourceId = audienceMode === "all" && miniAppUrl() ? nextInvite.get(draft.adminUserId) : undefined;
  if (miniAppUrl() && audienceMode === "all") {
    const fresh = await refreshCalendar(calendarDb, true);
    if (fresh.stale) { await ctx.reply("Не удалось проверить афишу. Повторите превью после обновления расписания."); return; }
    const day = new Date(initialFreshness.meetingDateYmd + "T00:00:00+03:00");
    const candidates = await calendarDb.event.findMany({ where: { sourceId: { not: null }, status: "published",
      startAt: { gte: day, lt: new Date(day.getTime()+86400000) } } });
    const selected = candidates.find(e => e.sourceId === draft.calendarSourceId);
    if ((draft.calendarSourceId || candidates.length) && (!selected || selected.bookingClosed || selected.broadcastId)) {
      await ctx.reply(["Выберите доступную встречу для этой рассылки и повторите превью.",
        ...candidates.slice(0,15).map(e => e.title + " · /calendar_invite " + e.sourceId)].join("\n"));
      return;
    }
    if (selected?.feeMode === "transfer" && !draft.requiresPayment) {
      await ctx.reply("Для этой встречи включена предоплата. Выберите рассылку с оплатой."); return;
    }
  }
  const footerNote =
    `\n\n+ опрос «${INVITE_MEETING_POLL_QUESTION}» (${INVITE_MEETING_POLL_OPTIONS[0]} / ${INVITE_MEETING_POLL_OPTIONS[1]})` +
    (draft.calendarSourceId ? "\nАфиша · ID: " + draft.calendarSourceId + "\n" : "") + payNote +
    audienceNote +
    `\nНажмите «Отправить всем» — разошлю по выбранной аудитории.`;
  const fullCaption =
    `📋 <b>Превью приглашения</b>\n\n` +
    `<b>Текст для получателей:</b>\n` +
    recipientSample +
    footerNote;
  const plan = planPhotoWithText(fullCaption, {
    overflowPhotoCaption:
      "📋 <b>Превью приглашения</b>\n<i>Полный текст — в следующем сообщении (лимит подписи к фото Telegram — 1024 символа).</i>",
  });

  // Capture and audience resolution await I/O: the Moscow date may have changed.
  const freshness = checkInviteMeetingFreshness(draft.announceText);
  if (!freshness.ok) {
    clearInviteDraft(draft.adminUserId);
    await ctx.reply(inviteMeetingFreshnessMessage(freshness.reason));
    return;
  }
  const preview = await ctx.replyWithPhoto(invitePhotoPayload(draft), {
    caption: plan.mode === "caption" ? plan.caption : plan.photoCaption,
    parse_mode: "HTML",
    ...invitePreviewKeyboard(),
  });
  if (plan.mode === "split") {
    const followUp = `Текст для получателей:\n${recipientSample}${footerNote}`;
    for (const part of chunkTelegramText(followUp)) {
      await ctx.reply(part);
    }
  }
  draft.previewMessageId = preview.message_id;
  draft.approvedAudience = audienceMode;
  draft.approvedRecipients = recipients;
}

async function resolveLastMeetingAnnounceForInvite(
  prisma: PrismaClient,
): Promise<Awaited<ReturnType<typeof loadLastMeetingAnnounce>>> {
  const fromFile = await loadLastMeetingAnnounce();
  if (fromFile) return fromFile;

  const cached = await readLessonAnnounceReady(prisma);
  if (!cached?.text?.trim() || !cached.fileId?.trim()) return null;
  return {
    announceText: cached.text.trim(),
    photoFileId: cached.fileId.trim(),
    localImagePath: null,
    publishedAt: "",
  };
}

function setInviteDraftFromLoaded(
  uid: number,
  loaded: { announceText: string; photoFileId: string | null; localImagePath: string | null },
  requiresPayment: boolean,
): InviteDraft {
  const draft: InviteDraft = {
    adminUserId: uid,
    photoFileId: loaded.photoFileId ?? "",
    announceText: loaded.announceText,
    requiresPayment,
  };
  if (loaded.localImagePath) draft.localImagePath = loaded.localImagePath;
  inviteDrafts.set(uid, draft);
  touchInviteDraftTimeout(uid);
  return draft;
}

function beginInviteDraft(uid: number, requiresPayment: boolean): void {
  clearInviteDraft(uid);
  inviteDrafts.set(uid, {
    adminUserId: uid,
    photoFileId: "",
    announceText: "",
    requiresPayment,
  });
  touchInviteDraftTimeout(uid);
}

function draftAwaitingPhotoWithCaption(uid: number): boolean {
  const d = inviteDrafts.get(uid);
  return Boolean(d && !draftHasPhoto(d));
}

/** Перехват фото/текста черновика приглашения — регистрировать рано в index.ts. */
export function registerInviteDraftCapture(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.use(async (ctx, next) => {
    const uid = ctx.from?.id;
    const msg = ctx.message;
    if (!uid || !msg || ctx.chat?.type !== "private") return next();

    if ("text" in msg && msg.text.startsWith("/")) {
      if (inviteDrafts.has(uid)) clearInviteDraft(uid);
      return next();
    }

    if (!inviteDrafts.has(uid)) return next();
    if (!(await isBroadcasterAdmin(prisma, env, uid))) {
      clearInviteDraft(uid);
      return next();
    }

    if ("photo" in msg && msg.photo?.length && draftAwaitingPhotoWithCaption(uid)) {
      const caption = "caption" in msg && typeof msg.caption === "string" ? msg.caption.trim() : "";
      if (caption.length < 3) {
        await ctx.reply(
          "Пришлите <b>фото с подписью</b> — текст анонса пишите в подписи к картинке (одним сообщением).",
          { parse_mode: "HTML" },
        );
        return;
      }
      const photo = msg.photo[msg.photo.length - 1]!;
      const draft = inviteDrafts.get(uid)!;
      draft.photoFileId = photo.file_id;
      draft.announceText = caption;
      touchInviteDraftTimeout(uid);
      await showInvitePreview(ctx, draft, env);
      return;
    }

    if (draftAwaitingPhotoWithCaption(uid)) {
      await ctx.reply(
        "Пришлите <b>фото с подписью</b> — картинка и текст анонса в одном сообщении (подпись под фото).",
        { parse_mode: "HTML" },
      );
      return;
    }

    return next();
  });
}

async function applyLinkedVote(db: PrismaClient, broadcastId: string, from: { id: number; first_name: string; username?: string },
  action: "book" | "cancel", paid: boolean): Promise<string | null> {
  if (!miniAppUrl()) return null;
  const event = await db.event.findUnique({ where: { broadcastId } });
  if (!event) return null;
  const sync = await refreshCalendar(db, true);
  if (sync.stale) return "Расписание временно недоступно. Проверьте запись в афише.";
  const user = await db.user.upsert({ where: { tgId: BigInt(from.id) }, create: { tgId: BigInt(from.id), username: from.username, displayName: from.first_name }, update: {} });
  try {
    await changeBooking(db, event.id, user.id, action, "bot", paid);
    return null;
  } catch (error) {
    if (error instanceof BookingError) return error.message;
    throw error;
  }
}

export function registerBroadcasterModule(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
): void {
  registerCalendarAdmin(bot, prisma, env);
  void ensureUsersCsv().catch((e) => console.error("[broadcaster] ensureUsersCsv:", e));

  bot.command("start", async (ctx) => {
    if (ctx.chat?.type !== "private") return;
    await performFamilyCheckin(ctx, prisma, env);
  });

  bot.action(CB_JOIN_FAMILY, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    await ctx.answerCbQuery().catch(() => {});
    await performFamilyCheckin(ctx, prisma, env);
  });

  bot.action(CB_INVITE_STATS, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    const uid = ctx.from?.id;
    if (uid == null) return;
    await ctx.answerCbQuery().catch(() => {});
    if (!(await isBroadcasterAdmin(prisma, env, uid))) {
      await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
      return;
    }
    try {
      await sendInviteStatsReply(ctx, env);
    } catch (e) {
      console.error("[invite-stats] action:", e);
      await ctx
        .reply("Не удалось собрать статистику. Попробуйте ещё раз через минуту.")
        .catch(() => {});
    }
  });

  bot.action(CB_INVITE_FAMILY_BASE, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    const uid = ctx.from?.id;
    if (uid == null) return;
    await ctx.answerCbQuery().catch(() => {});
    if (!(await isBroadcasterAdmin(prisma, env, uid))) {
      await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
      return;
    }
    await sendFamilyCheckinBaseReply(ctx);
  });

  async function startLastAnnounceInviteFlow(
    ctx: Context,
    prisma: PrismaClient,
    uid: number,
    requiresPayment: boolean,
  ): Promise<void> {
    const loaded = await resolveLastMeetingAnnounceForInvite(prisma);
    if (!loaded) {
      await ctx.reply(
        "Пока нет сохранённого анонса встречи.\n\n" +
          "Сначала опубликуйте анонс через «📋 Анонс» (/draft_post) или /lesson_announce_send — " +
          "после публикации он появится здесь.",
      );
      return;
    }
    const freshness = checkInviteMeetingFreshness(loaded.announceText);
    if (!freshness.ok) {
      clearInviteDraft(uid);
      await ctx.reply(inviteMeetingFreshnessMessage(freshness.reason));
      return;
    }

    await upsertCheckinUser(uid, {
      username: ctx.from?.username,
      firstName: ctx.from?.first_name,
    });
    clearInviteDraft(uid);
    const draft = setInviteDraftFromLoaded(uid, loaded, requiresPayment);
    const modeLabel = requiresPayment ? "💳 с оплатой (400 ₽)" : "🆓 без оплаты";
    await ctx.reply(
      `📨 <b>Последний опубликованный анонс</b> · ${modeLabel}\n\n` +
        "Ниже превью. К каждому получателю уйдёт «Բարև, @username ❤️ Лови анонс нашей встречи!» + текст, " +
        `затем опрос «${INVITE_MEETING_POLL_QUESTION}».` +
        (requiresPayment
          ? "\nПосле ответа «приду» — реквизиты оплаты и кнопка «Готово!»."
          : "") +
        "\n\nНажмите «Отправить всем» или «Отменить».",
      { parse_mode: "HTML" },
    );
    await showInvitePreview(ctx, draft, env);
  }

  bot.action(CB_INVITE_ANNOUNCE_PAY_CHOICE, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    const uid = ctx.from?.id;
    if (uid == null) return;
    await ctx.answerCbQuery().catch(() => {});
    if (!(await isBroadcasterAdmin(prisma, env, uid))) {
      await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
      return;
    }
    pendingInviteIntent.set(uid, "last_announce");
    await ctx.reply(
      "📨 <b>Отправить анонс встречи</b>\n\nВыберите режим:\n" +
        "• <b>Без оплаты</b> — обычная рассылка, после опроса сразу «ждём тебя».\n" +
        "• <b>С оплатой</b> — после «приду» бот пришлёт реквизиты (400 ₽) и кнопку «Готово!».",
      { parse_mode: "HTML", ...inviteAnnouncePayModeKeyboard() },
    );
  });

  /** Старый callback — тот же выбор режима. */
  bot.action(CB_INVITE_LAST_ANNOUNCE, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    const uid = ctx.from?.id;
    if (uid == null) return;
    await ctx.answerCbQuery().catch(() => {});
    if (!(await isBroadcasterAdmin(prisma, env, uid))) {
      await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
      return;
    }
    pendingInviteIntent.set(uid, "last_announce");
    await ctx.reply(
      "📨 <b>Отправить анонс встречи</b>\n\nВыберите режим оплаты:",
      { parse_mode: "HTML", ...inviteAnnouncePayModeKeyboard() },
    );
  });

  bot.action(CB_INVITE_SEND_FREE, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    const uid = ctx.from?.id;
    if (uid == null) return;
    await ctx.answerCbQuery("Без оплаты").catch(() => {});
    if (!(await isBroadcasterAdmin(prisma, env, uid))) {
      await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
      return;
    }
    pendingInviteIntent.delete(uid);
    /** Сразу превью последнего анонса — без повторного выбора оплаты. */
    await startLastAnnounceInviteFlow(ctx, prisma, uid, false);
  });

  bot.action(CB_INVITE_SEND_PAID, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    const uid = ctx.from?.id;
    if (uid == null) return;
    await ctx.answerCbQuery("С оплатой").catch(() => {});
    if (!(await isBroadcasterAdmin(prisma, env, uid))) {
      await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
      return;
    }
    pendingInviteIntent.delete(uid);
    await startLastAnnounceInviteFlow(ctx, prisma, uid, true);
  });

  /** Устаревшая кнопка «Пригласить на встречу» — тот же поток, что «Отправить анонс…». */
  bot.action(CB_INVITE_MEETING, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    const uid = ctx.from?.id;
    if (uid == null) return;
    await ctx.answerCbQuery().catch(() => {});
    if (!(await isBroadcasterAdmin(prisma, env, uid))) {
      await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
      return;
    }
    pendingInviteIntent.set(uid, "last_announce");
    await ctx.reply(
      "📨 <b>Отправить анонс встречи</b>\n\nВыберите режим:\n" +
        "• <b>Без оплаты</b> — обычная рассылка, после опроса сразу «ждём тебя».\n" +
        "• <b>С оплатой</b> — после «приду» бот пришлёт реквизиты (400 ₽) и кнопку «Готово!».",
      { parse_mode: "HTML", ...inviteAnnouncePayModeKeyboard() },
    );
  });

  /** «Последний анонс» после уже выбранной оплаты — не спрашивать оплату снова. */
  bot.action(CB_INVITE_USE_LAST_ANNOUNCE, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    const uid = ctx.from?.id;
    if (uid == null) return;
    await ctx.answerCbQuery().catch(() => {});
    if (!(await isBroadcasterAdmin(prisma, env, uid))) {
      await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
      return;
    }
    const existing = inviteDrafts.get(uid);
    const requiresPayment = existing?.requiresPayment === true;
    await startLastAnnounceInviteFlow(ctx, prisma, uid, requiresPayment);
  });

  bot.action(CB_INVITE_SEND_ALL, async (ctx) => {
    const uid = ctx.from?.id;
    if (uid == null || ctx.chat?.type !== "private") {
      await ctx.answerCbQuery().catch(() => {});
      return;
    }
    await ctx.answerCbQuery("Проверяю приглашение…").catch(() => {});
    if (!(await isBroadcasterAdmin(prisma, env, uid))) return;

    const draft = inviteDrafts.get(uid);
    if (!draft?.announceText || !draftHasPhoto(draft)) {
      await ctx.reply("Черновик устарел. Начните снова с кнопки приглашения.");
      return;
    }

    if (!isCurrentInvitePreview(ctx, draft)) {
      await ctx.reply("Эта кнопка относится к старому превью. Проверьте последнее приглашение — ничего не отправлено.");
      return;
    }
    const currentAudience = await getInviteAudienceMode();
    if (currentAudience !== draft.approvedAudience || !draft.approvedRecipients) {
      await ctx.reply("Аудитория изменилась после превью. Создайте новое превью и проверьте получателей — ничего не отправлено.");
      return;
    }
    // Recheck after asynchronous authorization/audience reads, then claim synchronously.
    if (inviteDrafts.get(uid) !== draft) return;
    const freshness = checkInviteMeetingFreshness(draft.announceText);
    if (!freshness.ok) {
      clearInviteDraft(uid);
      await ctx.reply(inviteMeetingFreshnessMessage(freshness.reason));
      return;
    }

    if (draft.calendarSourceId) nextInvite.delete(uid);
    clearInviteDraft(uid);
    try {
      await ctx.editMessageReplyMarkup({ inline_keyboard: [] }).catch(() => {});
    } catch {
      /* превью без клавиатуры */
    }
    await ctx.reply("Рассылка запущена, это займёт несколько минут…").catch(() => {});
    void runInviteMeetingCampaign(bot, ctx, draft).catch((e) => {
      console.error("[invite-send-all] campaign:", e);
      void ctx
        .reply("Рассылка завершилась с ошибкой. Проверьте логи или попробуйте снова.")
        .catch(() => {});
    });
  });

  bot.action(CB_INVITE_AUDIENCE_ALL, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    const uid = ctx.from?.id;
    if (uid == null) return;
    await ctx.answerCbQuery().catch(() => {});
    if (!(await isBroadcasterAdmin(prisma, env, uid))) {
      await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
      return;
    }
    await setInviteAudienceMode("all");
    await ctx.reply(
      "✅ Рычаг ЛС: <b>анонсы всем</b> из базы семьи.\n" +
        "Следующая рассылка приглашений уйдёт всем чекинам (+ вам, если вас ещё нет в базе).",
      { parse_mode: "HTML" },
    );
  });

  bot.action(CB_INVITE_AUDIENCE_CREATOR, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    const uid = ctx.from?.id;
    if (uid == null) return;
    await ctx.answerCbQuery().catch(() => {});
    if (!(await isBroadcasterAdmin(prisma, env, uid))) {
      await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
      return;
    }
    await setInviteAudienceMode("creator_only");
    const creatorId = resolveBotCreatorTelegramUserId(env);
    await ctx.reply(
      "🧪 Рычаг ЛС: <b>анонсы только создателю</b> (тест).\n" +
        `Получатель: ${creatorId != null ? `user_id=${creatorId}` : "создатель не задан в .env — уйдёт инициатору рассылки"}.\n` +
        "Когда всё проверите — нажмите «📬 Анонсы всем».",
      { parse_mode: "HTML" },
    );
  });

  bot.action(CB_INVITE_CANCEL, async (ctx) => {
    const uid = ctx.from?.id;
    if (uid == null) return;
    const draft = inviteDrafts.get(uid);
    if (!draft || !isCurrentInvitePreview(ctx, draft)) {
      await ctx.answerCbQuery("Превью устарело").catch(() => {});
      return;
    }
    clearInviteDraft(uid);
    pendingInviteIntent.delete(uid);
    await ctx.answerCbQuery("Отменено").catch(() => {});
    try {
      await ctx.editMessageCaption("❌ Рассылка отменена.").catch(() => {});
    } catch {
      await ctx.reply("❌ Рассылка отменена.").catch(() => {});
    }
  });

  bot.action(new RegExp(`^${CB_INVITE_PAID_DONE_PREFIX}(.+)$`), async (ctx) => {
    const data = "data" in ctx.callbackQuery ? ctx.callbackQuery.data : "";
    const broadcastId = parseInvitePaidDoneBroadcastId(data ?? "");
    const uid = ctx.from?.id;
    if (ctx.chat?.type !== "private" || !broadcastId || uid == null) {
      await ctx.answerCbQuery().catch(() => {});
      return;
    }
    await ctx.answerCbQuery("Принято").catch(() => {});

    const existing = await getBroadcastResponse(broadcastId, uid);
    if (!existing || existing.response !== "yes") {
      await ctx.reply("Сначала отметьтесь в опросе, что придёте.").catch(() => {});
      return;
    }
    const problem = await applyLinkedVote(prisma, broadcastId, ctx.from!, "book", true);
    if (problem) { await ctx.reply(problem); return; }
    if (existing.paymentConfirmed && existing.confirmationSent) {
      await ctx.reply(INVITE_YES_CONFIRM_TEXT).catch(() => {});
      return;
    }

    await recordBroadcastResponse(broadcastId, uid, "yes", {
      paymentPromptSent: true,
      paymentConfirmed: true,
      confirmationSent: true,
    });
    try {
      await ctx.editMessageReplyMarkup({ inline_keyboard: [] }).catch(() => {});
    } catch {
      /* ignore */
    }
    await ctx.reply(INVITE_YES_CONFIRM_TEXT).catch(() => {});
  });

  bot.on("poll_answer", async (ctx) => {
    const pa = ctx.update.poll_answer;
    if (!pa?.user?.id || !pa.poll_id) return;

    const meta = await lookupInvitePoll(pa.poll_id);
    if (!meta) return;

    const uid = pa.user.id;
    if (uid !== meta.userId) return;

    const optionId = pa.option_ids[0];
    const response = optionId === 0 ? "yes" : optionId === 1 ? "no" : null;
    if (!response) return;

    const existing = await getBroadcastResponse(meta.broadcastId, uid);
    const alreadyConfirmed = existing?.confirmationSent === true;
    const latest = await getLatestInviteBroadcastMeta();
    /** Флаг с опроса или с метаданных той же рассылки (если в индексе опроса забыли requiresPayment). */
    const requiresPayment =
      meta.requiresPayment === true ||
      (latest?.broadcastId === meta.broadcastId && latest.requiresPayment === true);

    if (response === "no" || !requiresPayment || existing?.paymentConfirmed) {
      const problem = await applyLinkedVote(prisma, meta.broadcastId, pa.user, response === "no" ? "cancel" : "book", existing?.paymentConfirmed === true);
      if (problem) { await ctx.telegram.sendMessage(uid, problem).catch(() => {}); return; }
    }
    if (response === "no") {
      await recordBroadcastResponse(meta.broadcastId, uid, "no", {
        confirmationSent: alreadyConfirmed,
        paymentPromptSent: false,
        paymentConfirmed: false,
      });
      if (alreadyConfirmed) return;
      try {
        await ctx.telegram.sendMessage(uid, INVITE_NO_CONFIRM_TEXT);
        await recordBroadcastResponse(meta.broadcastId, uid, "no", { confirmationSent: true });
      } catch (e) {
        console.warn("[broadcaster] poll confirmation send failed:", e);
      }
      return;
    }

    /* response === "yes" */
    if (requiresPayment) {
      if (existing?.paymentConfirmed) {
        if (!alreadyConfirmed) {
          try {
            await ctx.telegram.sendMessage(uid, INVITE_YES_CONFIRM_TEXT);
            await recordBroadcastResponse(meta.broadcastId, uid, "yes", {
              paymentConfirmed: true,
              paymentPromptSent: true,
              confirmationSent: true,
            });
          } catch (e) {
            console.warn("[broadcaster] paid confirm resend failed:", e);
          }
        }
        return;
      }
      /** Уже ждут «Готово!» — не трогаем CSV (раньше сбрасывали paymentConfirmed). */
      if (existing?.paymentPromptSent) {
        return;
      }
      await recordBroadcastResponse(meta.broadcastId, uid, "yes", {
        paymentPromptSent: false,
        paymentConfirmed: false,
        confirmationSent: false,
      });
      try {
        await ctx.telegram.sendMessage(uid, INVITE_PAYMENT_INSTRUCTIONS_TEXT, {
          ...invitePaidDoneKeyboard(meta.broadcastId),
        });
        await recordBroadcastResponse(meta.broadcastId, uid, "yes", {
          paymentPromptSent: true,
          paymentConfirmed: false,
          confirmationSent: false,
        });
      } catch (e) {
        console.warn("[broadcaster] payment prompt send failed:", e);
      }
      return;
    }

    await recordBroadcastResponse(meta.broadcastId, uid, "yes", {
      confirmationSent: alreadyConfirmed,
    });
    if (alreadyConfirmed) return;

    try {
      await ctx.telegram.sendMessage(uid, INVITE_YES_CONFIRM_TEXT);
      await recordBroadcastResponse(meta.broadcastId, uid, "yes", { confirmationSent: true });
    } catch (e) {
      console.warn("[broadcaster] poll confirmation send failed:", e);
    }
  });
}
