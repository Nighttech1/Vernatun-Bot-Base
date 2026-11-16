import type { Telegram } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { postThreadOptsForChat } from "../games/gameThreadRouting.js";
import { resolveBroadcastTargets } from "./targetChat.js";
import { rememberPublishedPostFingerprint } from "./postFingerprint.js";

export type ModerationDraftPayload = {
  bodyText: string;
  sourceKind: "demo" | "rss" | "revise";
  rssDedupeKey?: string | null;
  rssFeedUrl?: string | null;
  rssTitle?: string | null;
  rssLink?: string | null;
};

const EMPTY_DRAFT: ModerationDraftPayload = {
  bodyText: "",
  sourceKind: "demo",
  rssDedupeKey: null,
  rssFeedUrl: null,
  rssTitle: null,
  rssLink: null,
};

export async function loadModerationDraft(prisma: PrismaClient): Promise<ModerationDraftPayload | null> {
  const row = await prisma.contentModerationDraft.findUnique({ where: { id: 1 } });
  if (!row) return null;
  return {
    bodyText: row.bodyText,
    sourceKind: row.sourceKind as ModerationDraftPayload["sourceKind"],
    rssDedupeKey: row.rssDedupeKey,
    rssFeedUrl: row.rssFeedUrl,
    rssTitle: row.rssTitle,
    rssLink: row.rssLink,
  };
}

export async function hasPendingModerationDraft(prisma: PrismaClient): Promise<boolean> {
  const d = await loadModerationDraft(prisma);
  return Boolean(d && d.bodyText.trim().length > 20);
}

export async function saveModerationDraft(prisma: PrismaClient, payload: ModerationDraftPayload): Promise<void> {
  await prisma.contentModerationDraft.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      bodyText: payload.bodyText,
      sourceKind: payload.sourceKind,
      rssDedupeKey: payload.rssDedupeKey ?? null,
      rssFeedUrl: payload.rssFeedUrl ?? null,
      rssTitle: payload.rssTitle ?? null,
      rssLink: payload.rssLink ?? null,
    },
    update: {
      bodyText: payload.bodyText,
      sourceKind: payload.sourceKind,
      rssDedupeKey: payload.rssDedupeKey ?? null,
      rssFeedUrl: payload.rssFeedUrl ?? null,
      rssTitle: payload.rssTitle ?? null,
      rssLink: payload.rssLink ?? null,
    },
  });
}

export async function clearModerationDraft(prisma: PrismaClient): Promise<void> {
  await saveModerationDraft(prisma, EMPTY_DRAFT);
}

export function formatDraftInstructions(): string {
  return (
    "Черновик поста (ещё не в группе).\n\n" +
    "Чтобы опубликовать в целевой чат по правилам NODE_ENV — напишите одним сообщением: в атаку\n\n" +
    "Правка через ИИ: /post_revise_begin — затем одним сообщением замечания.\n" +
    "Сброс без публикации: /post_discard\n\n" +
    "────────\n\n"
  );
}

export async function sendDraftToModeratorTelegram(
  telegram: Telegram,
  moderatorUserId: number,
  bodyText: string,
): Promise<void> {
  const header = formatDraftInstructions();
  const chunkLimit = 3900;
  const full = `${header}${bodyText}`;
  if (full.length <= chunkLimit) {
    await telegram.sendMessage(moderatorUserId, full.length > 4096 ? full.slice(0, 4090) + "…" : full);
    return;
  }
  await telegram.sendMessage(moderatorUserId, header.trimEnd());
  const body = bodyText.length > 4000 ? `${bodyText.slice(0, 3997)}…` : bodyText;
  await telegram.sendMessage(moderatorUserId, body);
}

export async function publishModerationDraft(
  prisma: PrismaClient,
  telegram: Telegram,
  env: EnvShape,
): Promise<{ ok: true; chatId: string; label: string } | { ok: false; reason: string }> {
  const draft = await loadModerationDraft(prisma);
  if (!draft || draft.bodyText.trim().length < 5) {
    return { ok: false, reason: "Нет черновика для публикации. Сначала сгенерируйте пост (/content_demo или RSS)." };
  }

  const targets = resolveBroadcastTargets(env);
  if (targets.length === 0) {
    return {
      ok: false,
      reason: "Нет настроенного целевого чата (проверьте NODE_ENV, MAIN_CHAT_ID и BROADCAST_CHAT_MODE в .env на сервере).",
    };
  }

  const body = draft.bodyText.length > 4000 ? `${draft.bodyText.slice(0, 3997)}…` : draft.bodyText;

  try {
    for (const target of targets) {
      await telegram.sendMessage(target.chatId, body, postThreadOptsForChat(String(target.chatId), env));
    }
  } catch (e) {
    console.error("[moderation] sendMessage в целевой чат:", e);
    return { ok: false, reason: "Telegram не принял сообщение (права бота, ID чата или сеть). Смотрите лог сервера." };
  }

  await rememberPublishedPostFingerprint(prisma, draft.bodyText);

  if (draft.sourceKind === "rss" && draft.rssDedupeKey) {
    await prisma.postedFeedItem.upsert({
      where: { dedupeKey: draft.rssDedupeKey },
      create: {
        dedupeKey: draft.rssDedupeKey,
        feedUrl: draft.rssFeedUrl ?? "",
        title: draft.rssTitle ?? null,
        link: draft.rssLink ?? null,
      },
      update: {
        feedUrl: draft.rssFeedUrl ?? "",
        title: draft.rssTitle ?? null,
        link: draft.rssLink ?? null,
      },
    });
    await prisma.rssDraftHold.delete({ where: { dedupeKey: draft.rssDedupeKey } }).catch(() => {});
    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { lastAutoPostAt: new Date() },
    });
  }

  await clearModerationDraft(prisma);
  return {
    ok: true,
    chatId: targets.map((t) => t.chatId).join(","),
    label: targets.map((t) => t.label).join(" + "),
  };
}

export async function discardModerationDraft(prisma: PrismaClient): Promise<{ releasedRss: boolean }> {
  const draft = await loadModerationDraft(prisma);
  let releasedRss = false;
  if (draft?.rssDedupeKey) {
    await prisma.rssDraftHold.delete({ where: { dedupeKey: draft.rssDedupeKey } }).catch(() => {});
    releasedRss = true;
  }
  await clearModerationDraft(prisma);
  return { releasedRss };
}
