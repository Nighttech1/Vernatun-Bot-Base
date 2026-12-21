import { Markup } from "telegraf";

import { miniAppUrl } from "../modules/calendar/url.js";

function calendarRow() {
  const url = miniAppUrl();
  return url ? [[Markup.button.webApp("Расписание и запись", url)]] : [];
}

export const CB_JOIN_FAMILY = "tap_join_family";
export const CB_INVITE_STATS = "tap_invite_stats";
export const CB_INVITE_FAMILY_BASE = "tap_invite_family_base";
export const CB_INVITE_LAST_ANNOUNCE = "tap_invite_last_announce";
export const CB_INVITE_MEETING = "tap_invite_meeting";
/** Выбор режима: анонс без оплаты / с оплатой. */
export const CB_INVITE_ANNOUNCE_PAY_CHOICE = "tap_invite_announce_pay_choice";
export const CB_INVITE_SEND_FREE = "tap_invite_send_free";
export const CB_INVITE_SEND_PAID = "tap_invite_send_paid";
/** Рычаг аудитории ЛС-рассылки приглашений. */
export const CB_INVITE_AUDIENCE_ALL = "tap_invite_audience_all";
export const CB_INVITE_AUDIENCE_CREATOR = "tap_invite_audience_creator";
/** Manual private question generation; handled separately from the tap dispatcher. */
export const CB_MEETING_QUESTIONS = "pf_meeting_questions";

/** Кнопка: взять последний анонс, сохраняя уже выбранный режим оплаты из черновика. */
export const CB_INVITE_USE_LAST_ANNOUNCE = "tap_invite_use_last_announce";

/** После выбора оплаты (ручной фото-поток) — последний анонс без повторного выбора оплаты. */
export function inviteMeetingStartKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("📤 Отправить последний анонс встречи", CB_INVITE_USE_LAST_ANNOUNCE)],
  ]);
}

/** После «отправить анонс с/без оплаты» — выбор режима. */
export function inviteAnnouncePayModeKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("🆓 Без оплаты", CB_INVITE_SEND_FREE)],
    [Markup.button.callback("💳 С оплатой (400 ₽)", CB_INVITE_SEND_PAID)],
  ]);
}

/** Единственная кнопка для обычных пользователей в личке. */
export function publicFamilyInlineKeyboard() {
  return Markup.inlineKeyboard([...calendarRow(), [Markup.button.callback("Вступить в семью", CB_JOIN_FAMILY)]]);
}

/** Меню Картеля: семья + приглашения + все прежние кнопки. */
export function cartelQuickInlineKeyboard(options: { meetingQuestions?: boolean } = {}) {
  return Markup.inlineKeyboard([
    ...calendarRow(),
    [Markup.button.callback("Вступить в семью", CB_JOIN_FAMILY)],
    [
      Markup.button.callback("Статистика приглашённых", CB_INVITE_STATS),
      Markup.button.callback("База семьи для рассылки", CB_INVITE_FAMILY_BASE),
    ],
    [
      Markup.button.callback("📨 Анонс", CB_INVITE_SEND_FREE),
      Markup.button.callback("💳 Анонс с оплатой", CB_INVITE_SEND_PAID),
    ],
    [
      Markup.button.callback("📬 Анонсы всем", CB_INVITE_AUDIENCE_ALL),
      Markup.button.callback("🧪 Анонсы только создателю", CB_INVITE_AUDIENCE_CREATOR),
    ],
    [Markup.button.callback("🏆 Топ", "tap_top")],
    [
      Markup.button.callback("🗄 База (dbcheck)", "tap_dbcheck"),
      Markup.button.callback("🤖 ИИ (aicheck)", "tap_aicheck"),
    ],
    [
      Markup.button.callback("📋 Анонс", "tap_draft_post"),
      Markup.button.callback("Промт анонса", "tap_announce_prompt"),
    ],
    ...(options.meetingQuestions ? [[Markup.button.callback("📝 Статья сейчас", "art:now"), Markup.button.callback("Статьи", "art:menu")]] : []),
    ...(options.meetingQuestions ? [[Markup.button.callback("🗣 Сформировать вопросы", CB_MEETING_QUESTIONS)]] : []),
    [Markup.button.callback("Карточка слов", "pf_vocab_start")],
    [Markup.button.callback("🗓 Расписание", "schedule_start")],
    [Markup.button.callback("📷 Фото форматов встреч", "format_photos")],
    [Markup.button.callback("📸 Отчёт о встрече", "pf_report_start")],
    [
      Markup.button.callback("▶️ Старт", "tap_start"),
      Markup.button.callback("📖 Справка", "tap_help"),
      Markup.button.callback("👂 Чаты", "tap_bot_listen"),
    ],
    [
      Markup.button.callback("Картель: список", "tap_cartel_set"),
      Markup.button.callback("Картель: +id", "tap_cartel_add"),
    ],
    [Markup.button.callback("Админы → база", "tap_sync_admins")],
    [
      Markup.button.callback("Текст say_hi", "tap_say_hi_setup"),
      Markup.button.callback("Привет новичка", "tap_new_member_welcome_setup"),
    ],
    [Markup.button.callback("Отправить say_hi", "tap_say_hi")],
    [
      Markup.button.callback(
        "📌 Только заданные темы (вкл/выкл)",
        "tap_forum_gate",
      ),
    ],
  ]);
}
