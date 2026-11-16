import { Markup, type Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../../env.js";
import type { AiEnvKeys } from "../../llm/keys.js";
import { requirePrivateCartelMember } from "../../admin/cartelAuth.js";
import { escapeHtml } from "../../telegram/format.js";
import { clearAwaitingAnnounceBrief } from "../preflightPoster/registerPreflightPoster.js";
import { extractAnnounceTopic, generateMeetingReportText } from "./generateReportText.js";
import { meetingReportPublishHint, publishMeetingReportToChannel } from "./publishReport.js";
import { resolveLastAnnounceTheme } from "./resolveAnnounceTheme.js";
import {
  MEETING_REPORT_MEDIA_MAX,
  type MeetingReportDraftState,
  type ReportMediaItem,
} from "./types.js";

const CB_START = "pf_report_start";
const CB_DONE = "pf_report_done";
const CB_OK = "pf_report_ok";
const CB_REGEN = "pf_report_regen";
const CB_EDIT = "pf_report_edit";
const CB_TOPIC = "pf_report_topic";
const CB_CANCEL = "pf_report_cancel";

const SESSION_MS = 45 * 60 * 1000;
const ALBUM_FLUSH_MS = 1200;

type CollectingSession = {
  media: ReportMediaItem[];
  albumBuffers: Map<string, ReportMediaItem[]>;
  albumTimers: Map<string, NodeJS.Timeout>;
  sessionTimer: NodeJS.Timeout;
};

const collecting = new Map<number, CollectingSession>();
const drafts = new Map<number, MeetingReportDraftState>();
const awaitingManualText = new Map<number, NodeJS.Timeout>();
const awaitingTopicText = new Map<number, NodeJS.Timeout>();

export function isAwaitingMeetingReportCapture(uid: number): boolean {
  return collecting.has(uid) || awaitingManualText.has(uid) || awaitingTopicText.has(uid);
}

export function hasActiveMeetingReportDraft(uid: number): boolean {
  return drafts.has(uid) || isAwaitingMeetingReportCapture(uid);
}

function clearSessionTimer(s: CollectingSession): void {
  clearTimeout(s.sessionTimer);
  for (const t of s.albumTimers.values()) clearTimeout(t);
  s.albumTimers.clear();
  s.albumBuffers.clear();
}

function clearCollecting(uid: number): void {
  const s = collecting.get(uid);
  if (s) {
    clearSessionTimer(s);
    collecting.delete(uid);
  }
}

function clearAwaitingManual(uid: number): void {
  const t = awaitingManualText.get(uid);
  if (t) clearTimeout(t);
  awaitingManualText.delete(uid);
}

function clearAwaitingTopic(uid: number): void {
  const t = awaitingTopicText.get(uid);
  if (t) clearTimeout(t);
  awaitingTopicText.delete(uid);
}

function clearAllReportState(uid: number): void {
  clearCollecting(uid);
  clearAwaitingManual(uid);
  clearAwaitingTopic(uid);
  drafts.delete(uid);
}

function armAwaitingManual(uid: number): void {
  clearAwaitingTopic(uid);
  clearAwaitingManual(uid);
  const t = setTimeout(() => awaitingManualText.delete(uid), SESSION_MS);
  awaitingManualText.set(uid, t);
}

function armAwaitingTopic(uid: number): void {
  clearAwaitingManual(uid);
  clearAwaitingTopic(uid);
  const t = setTimeout(() => awaitingTopicText.delete(uid), SESSION_MS);
  awaitingTopicText.set(uid, t);
}

function touchCollectingSession(uid: number): CollectingSession {
  const existing = collecting.get(uid);
  if (existing) {
    clearTimeout(existing.sessionTimer);
    existing.sessionTimer = setTimeout(() => clearCollecting(uid), SESSION_MS);
    return existing;
  }
  const session: CollectingSession = {
    media: [],
    albumBuffers: new Map(),
    albumTimers: new Map(),
    sessionTimer: setTimeout(() => clearCollecting(uid), SESSION_MS),
  };
  collecting.set(uid, session);
  return session;
}

function collectingKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("✅ Готово — сгенерировать отчёт", CB_DONE)],
    [Markup.button.callback("❌ Отменить", CB_CANCEL)],
  ]);
}

function preflightKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("✅ Одобрить и отправить в канал", CB_OK)],
    [Markup.button.callback("✏️ Свой текст", CB_EDIT)],
    [Markup.button.callback("🏷 Изменить тему", CB_TOPIC)],
    [Markup.button.callback("🔄 Перегенерировать текст", CB_REGEN)],
    [Markup.button.callback("❌ Отменить", CB_CANCEL)],
  ]);
}

function mediaFromMessage(msg: {
  photo?: Array<{ file_id: string }>;
  video?: { file_id: string };
}): ReportMediaItem | null {
  if (msg.photo?.length) {
    const photo = msg.photo[msg.photo.length - 1]!;
    return { kind: "photo", fileId: photo.file_id };
  }
  if (msg.video?.file_id) {
    return { kind: "video", fileId: msg.video.file_id };
  }
  return null;
}

function addUniqueMedia(session: CollectingSession, item: ReportMediaItem): boolean {
  if (session.media.some((m) => m.fileId === item.fileId)) return false;
  if (session.media.length >= MEETING_REPORT_MEDIA_MAX) return false;
  session.media.push(item);
  return true;
}

function flushAlbum(uid: number, groupId: string): void {
  const session = collecting.get(uid);
  if (!session) return;
  const buf = session.albumBuffers.get(groupId) ?? [];
  session.albumBuffers.delete(groupId);
  const t = session.albumTimers.get(groupId);
  if (t) clearTimeout(t);
  session.albumTimers.delete(groupId);
  for (const item of buf) addUniqueMedia(session, item);
}

async function buildAndSendPreflight(
  bot: Telegraf,
  env: EnvShape,
  aiKeys: AiEnvKeys,
  uid: number,
  media: ReportMediaItem[],
  announceTheme: string,
  options?: {
    reportTextIn?: string;
    topicOverride?: string | null;
    topicIsManual?: boolean;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const topicOverride = options?.topicOverride?.trim() || null;
  let reportText = options?.reportTextIn?.trim() ?? "";
  let topic =
    topicOverride && topicOverride.length >= 3
      ? topicOverride.slice(0, 180)
      : extractAnnounceTopic(announceTheme) || announceTheme.replace(/\s+/g, " ").trim().slice(0, 180);
  let topicIsManual = Boolean(options?.topicIsManual && topicOverride);

  if (!reportText) {
    const gen = await generateMeetingReportText(aiKeys, announceTheme, {
      topicOverride: topicOverride,
    });
    if (!gen.ok) return gen;
    reportText = gen.text;
    topic = gen.topic;
    if (topicOverride) topicIsManual = true;
  }

  const hint = meetingReportPublishHint(env);
  const previewCaption =
    reportText.length <= 900
      ? reportText
      : "📋 Текст отчёта длинный — полный вариант в следующем сообщении.";

  try {
    if (media.length === 1) {
      const m = media[0]!;
      if (m.kind === "video") {
        await bot.telegram.sendVideo(uid, m.fileId, { caption: previewCaption });
      } else {
        await bot.telegram.sendPhoto(uid, m.fileId, { caption: previewCaption });
      }
    } else {
      const payload = media.map((m, i) => {
        const base =
          m.kind === "video"
            ? ({ type: "video" as const, media: m.fileId })
            : ({ type: "photo" as const, media: m.fileId });
        if (i === 0) return { ...base, caption: previewCaption };
        return base;
      });
      await bot.telegram.sendMediaGroup(uid, payload);
    }

    if (reportText.length > 900) {
      await bot.telegram.sendMessage(uid, reportText);
    }

    const topicPreview = topic.replace(/\s+/g, " ").trim().slice(0, 180);
    const topicSource = topicIsManual ? "задана вручную" : "из анонса";
    const controls = await bot.telegram.sendMessage(
      uid,
      `<b>📋 Префлайт отчёта о встрече</b>\n` +
        `Медиа: ${media.length}. После одобрения уйдёт <b>только в канал</b>: ${escapeHtml(hint)}.\n\n` +
        `<i>Тема (${topicSource}):</i> «${escapeHtml(topicPreview)}${topic.length > 180 ? "…" : ""}»`,
      { parse_mode: "HTML", ...preflightKeyboard() },
    );

    drafts.set(uid, {
      adminUserId: uid,
      media: [...media],
      reportText,
      announceTheme,
      topic,
      topicIsManual,
      controlsMessageId: controls.message_id,
    });
    return { ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `Не удалось отправить префлайт: ${msg}` };
  }
}

async function startCollectingFlow(
  ctx: { reply: (t: string, extra?: object) => Promise<unknown>; from?: { id: number } },
  prisma: PrismaClient,
  env: EnvShape,
): Promise<void> {
  const uid = ctx.from!.id;
  clearAllReportState(uid);
  clearAwaitingAnnounceBrief(uid);

  const theme = await resolveLastAnnounceTheme(prisma);
  if (!theme) {
    await ctx.reply(
      "Пока нет сохранённого анонса встречи.\n\n" +
        "Сначала опубликуйте анонс через «📋 Анонс» (/draft_post) — после публикации тема появится здесь.",
    );
    return;
  }

  touchCollectingSession(uid);
  const preview = theme.text.replace(/\s+/g, " ").trim().slice(0, 220);
  await ctx.reply(
    `<b>Отчёт о встрече</b>\n\n` +
      `Тема из последнего анонса (${theme.source === "file" ? "файл" : "БД"}):\n` +
      `<i>«${escapeHtml(preview)}${theme.text.length > 220 ? "…" : ""}»</i>\n\n` +
      `Пришлите <b>фото и/или видео</b> со встречи (можно альбомом, до ${MEETING_REPORT_MEDIA_MAX} файлов).\n` +
      `Когда закончите — нажмите «Готово». Текст отчёта напишет нейросеть (3 предложения + финал с новой строки), затем префлайт.\n\n` +
      `<i>Публикация только в канал:</i> ${escapeHtml(meetingReportPublishHint(env))}`,
    { parse_mode: "HTML", ...collectingKeyboard() },
  );
}

/** Ранний перехват медиа/ручного текста отчёта — регистрировать рядом с invite/vocab. */
export function registerMeetingReportCapture(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
): void {
  bot.use(async (ctx, next) => {
    const uid = ctx.from?.id;
    const msg = ctx.message;
    if (!uid || !msg || ctx.chat?.type !== "private") return next();

    if ("text" in msg && typeof msg.text === "string" && msg.text.startsWith("/")) {
      if (
        collecting.has(uid) ||
        awaitingManualText.has(uid) ||
        awaitingTopicText.has(uid) ||
        drafts.has(uid)
      ) {
        clearAllReportState(uid);
      }
      return next();
    }

    if (awaitingTopicText.has(uid) && "text" in msg && typeof msg.text === "string") {
      const draft = drafts.get(uid);
      if (!draft) {
        clearAwaitingTopic(uid);
        return next();
      }
      if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
      const topic = msg.text.trim().replace(/\s+/g, " ");
      if (topic.length < 3) {
        await ctx.reply("Тема слишком короткая — напишите название встречи одним сообщением.");
        return;
      }
      clearAwaitingTopic(uid);
      await ctx.reply(`Тема обновлена: «${topic}». Пишу новый текст отчёта…`);
      const r = await buildAndSendPreflight(bot, env, aiKeys, uid, draft.media, draft.announceTheme, {
        topicOverride: topic,
        topicIsManual: true,
      });
      if (!r.ok) await ctx.reply(`Не получилось: ${r.error}`);
      return;
    }

    if (awaitingManualText.has(uid) && "text" in msg && typeof msg.text === "string") {
      const draft = drafts.get(uid);
      if (!draft) {
        clearAwaitingManual(uid);
        return next();
      }
      if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
      const manual = msg.text.trim();
      if (manual.length < 10) {
        await ctx.reply("Текст слишком короткий — пришлите полный текст отчёта одним сообщением.");
        return;
      }
      clearAwaitingManual(uid);
      draft.reportText = manual;
      const hint = meetingReportPublishHint(env);
      const topicPreview = draft.topic.replace(/\s+/g, " ").trim().slice(0, 180);
      const topicSource = draft.topicIsManual ? "задана вручную" : "из анонса";
      await ctx.reply(
        `<b>📋 Префлайт отчёта (свой текст)</b>\n\n${escapeHtml(manual)}\n\n` +
          `<i>Тема (${topicSource}):</i> «${escapeHtml(topicPreview)}»\n` +
          `<i>Куда уйдёт:</i> ${escapeHtml(hint)}`,
        { parse_mode: "HTML", ...preflightKeyboard() },
      );
      return;
    }

    if (!collecting.has(uid)) return next();
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) {
      clearCollecting(uid);
      return;
    }

    const item = mediaFromMessage(msg as { photo?: Array<{ file_id: string }>; video?: { file_id: string } });
    if (!item) {
      await ctx.reply(
        "Сейчас жду фото или видео. Когда всё отправили — нажмите «Готово».",
        collectingKeyboard(),
      );
      return;
    }

    const session = touchCollectingSession(uid);
    const groupId =
      "media_group_id" in msg && msg.media_group_id != null ? String(msg.media_group_id) : null;

    if (groupId) {
      const buf = session.albumBuffers.get(groupId) ?? [];
      if (!buf.some((x) => x.fileId === item.fileId)) buf.push(item);
      session.albumBuffers.set(groupId, buf);
      const prev = session.albumTimers.get(groupId);
      if (prev) clearTimeout(prev);
      session.albumTimers.set(
        groupId,
        setTimeout(() => {
          flushAlbum(uid, groupId);
        }, ALBUM_FLUSH_MS),
      );
      return;
    }

    if (session.media.length >= MEETING_REPORT_MEDIA_MAX) {
      await ctx.reply(
        `Уже ${MEETING_REPORT_MEDIA_MAX} файлов — максимум для одного поста. Нажмите «Готово».`,
        collectingKeyboard(),
      );
      return;
    }
    addUniqueMedia(session, item);
  });
}

export function registerMeetingReport(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
): void {
  bot.command("draft_report", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    await startCollectingFlow(ctx, prisma, env);
  });

  bot.action(CB_START, async (ctx) => {
    if (ctx.chat?.type !== "private") {
      await ctx.answerCbQuery("Только в личке").catch(() => {});
      return;
    }
    await ctx.answerCbQuery().catch(() => {});
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    await startCollectingFlow(ctx, prisma, env);
  });

  bot.action(CB_DONE, async (ctx) => {
    const uid = ctx.from?.id;
    if (!uid) return;
    await ctx.answerCbQuery("Генерирую текст…").catch(() => {});
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;

    const session = collecting.get(uid);
    if (!session || session.media.length === 0) {
      await ctx.reply("Сначала пришлите хотя бы одно фото или видео.");
      return;
    }
    for (const groupId of [...session.albumBuffers.keys()]) {
      flushAlbum(uid, groupId);
    }
    const media = [...session.media];
    clearCollecting(uid);

    const theme = await resolveLastAnnounceTheme(prisma);
    if (!theme) {
      await ctx.reply("Тема анонса пропала — опубликуйте анонс снова, затем повторите отчёт.");
      return;
    }

    await ctx.reply("Пишу текст отчёта по теме последнего анонса…");
    const r = await buildAndSendPreflight(bot, env, aiKeys, uid, media, theme.text);
    if (!r.ok) await ctx.reply(`Не получилось: ${r.error}`);
  });

  bot.action(CB_OK, async (ctx) => {
    const uid = ctx.from?.id;
    if (!uid) return;
    const d = drafts.get(uid);
    if (!d) {
      await ctx.answerCbQuery("Черновик устарел — снова «Отчёт о встрече»").catch(() => {});
      return;
    }
    await ctx.answerCbQuery("Публикую в канал…").catch(() => {});
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;

    const pub = await publishMeetingReportToChannel(ctx.telegram, env, d.media, d.reportText);
    drafts.delete(uid);
    clearAwaitingManual(uid);
    clearAwaitingTopic(uid);

    if (!pub.ok) {
      await ctx.reply(`Ошибка публикации: ${pub.error}`);
      return;
    }
    const okNote = pub.warnings
      ? `✅ Отчёт отправлен в канал (${pub.channelId}).\n\n⚠️ ${pub.warnings}`
      : `✅ Отчёт опубликован в канал (${pub.channelId}).`;
    try {
      if (d.controlsMessageId != null) {
        await ctx.telegram.editMessageText(uid, d.controlsMessageId, undefined, okNote).catch(() => {});
      }
    } catch {
      /* ignore */
    }
    await ctx.reply(okNote).catch(() => {});
  });

  bot.action(CB_REGEN, async (ctx) => {
    const uid = ctx.from?.id;
    if (!uid) return;
    const d = drafts.get(uid);
    if (!d) {
      await ctx.answerCbQuery("Черновик устарел").catch(() => {});
      return;
    }
    await ctx.answerCbQuery("Перегенерация текста…").catch(() => {});
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    clearAwaitingManual(uid);
    clearAwaitingTopic(uid);

    await ctx.reply(
      d.topicIsManual
        ? `Пишу новый текст по теме «${d.topic}»…`
        : "Пишу новый текст отчёта…",
    );
    const r = await buildAndSendPreflight(bot, env, aiKeys, uid, d.media, d.announceTheme, {
      topicOverride: d.topicIsManual ? d.topic : null,
      topicIsManual: d.topicIsManual,
    });
    if (!r.ok) await ctx.reply(`Перегенерация не удалась: ${r.error}`);
  });

  bot.action(CB_TOPIC, async (ctx) => {
    const uid = ctx.from?.id;
    if (!uid) return;
    const d = drafts.get(uid);
    if (!d) {
      await ctx.answerCbQuery("Черновик устарел").catch(() => {});
      return;
    }
    await ctx.answerCbQuery().catch(() => {});
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;

    armAwaitingTopic(uid);
    await ctx.reply(
      `Сейчас тема: «${escapeHtml(d.topic)}» (${d.topicIsManual ? "вручную" : "из анонса"}).\n\n` +
        `Пришлите <b>новую тему встречи</b> одним сообщением — перепишу текст отчёта под неё. Медиа останутся теми же.`,
      { parse_mode: "HTML" },
    );
  });

  bot.action(CB_EDIT, async (ctx) => {
    const uid = ctx.from?.id;
    if (!uid) return;
    const d = drafts.get(uid);
    if (!d) {
      await ctx.answerCbQuery("Черновик устарел").catch(() => {});
      return;
    }
    await ctx.answerCbQuery().catch(() => {});
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;

    armAwaitingManual(uid);
    await ctx.reply(
      "Пришлите <b>свой текст отчёта</b> одним сообщением. Медиа останутся теми же; после этого снова будут кнопки префлайта.",
      { parse_mode: "HTML" },
    );
  });

  bot.action(CB_CANCEL, async (ctx) => {
    const uid = ctx.from?.id;
    if (!uid) return;
    clearAllReportState(uid);
    await ctx.answerCbQuery("Отменено").catch(() => {});
    await ctx.reply("❌ Черновик отчёта отменён.").catch(() => {});
  });
}
