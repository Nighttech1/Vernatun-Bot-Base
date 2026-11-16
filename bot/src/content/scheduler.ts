import type { Telegram } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { AiEnvKeys } from "../llm/keys.js";
import type { EnvShape } from "../env.js";
import { postThreadOptsForChat } from "../games/gameThreadRouting.js";
import { generateUniqueClubPost, type GeneratedPost } from "./generateClubPost.js";
import { pickNextUnpostedItem, parseRssFeedUrls, type RssItemDraft } from "./rssService.js";
import { resolveBroadcastTargets } from "./targetChat.js";
import { rememberPublishedPostFingerprint } from "./postFingerprint.js";
import {
  hasPendingModerationDraft,
  saveModerationDraft,
  sendDraftToModeratorTelegram,
  clearModerationDraft,
} from "./moderationPublish.js";
import { recordRssSmmFilterSkip } from "./rssSmmFilterSkip.js";

const TICK_MS = 15 * 60 * 1000;

export type SchedulerDeps = {
  prisma: PrismaClient;
  telegram: Telegram;
  env: EnvShape;
  aiKeys: AiEnvKeys;
};

export type SchedulerTickOptions = {
  /** Для /rss_fetch: пропустить проверку интервала между автопостами. */
  skipInterval?: boolean;
};

/**
 * Один цикл: при соблюдении интервала по postsPerDay — взять RSS, сгенерировать пост, отправить, записать дедуп.
 */
export async function runContentSchedulerTick(
  d: SchedulerDeps,
  opts?: SchedulerTickOptions,
): Promise<void> {
  const cfg = await d.prisma.contentConfig.findUnique({ where: { id: 1 } });
  if (!cfg) return;

  const feeds = parseRssFeedUrls(cfg.rssFeedsJson);
  if (feeds.length === 0) return;

  const postsPerDay = Math.min(12, Math.max(1, cfg.postsPerDay));
  const minIntervalMs = (24 * 60 * 60 * 1000) / postsPerDay;

  const last = cfg.lastAutoPostAt;
  if (!opts?.skipInterval && last) {
    const elapsed = Date.now() - last.getTime();
    if (elapsed < minIntervalMs) return;
  }

  const targets = resolveBroadcastTargets(d.env);
  if (targets.length === 0) {
    console.warn("[scheduler] Нет целевого чата (например production без MAIN_CHAT_ID) — тик пропущен.");
    return;
  }

  const modUid = d.env.contentModerationTelegramUserId;
  if (modUid != null && (await hasPendingModerationDraft(d.prisma))) {
    console.log("[scheduler] Пропуск: ждём модерации черновика в личке.");
    return;
  }

  const MAX_FILTER_TRIES = 20;
  let chosen: { item: RssItemDraft; post: GeneratedPost } | null = null;

  for (let t = 0; t < MAX_FILTER_TRIES; t++) {
    const item = await pickNextUnpostedItem(d.prisma, feeds);
    if (!item) {
      break;
    }
    const post = await generateUniqueClubPost(d.prisma, d.aiKeys, item.body, {
      promptAppend: cfg.postPromptAppend,
    });
    if (post.source === "filter_skip") {
      await recordRssSmmFilterSkip(d.prisma, item.dedupeKey);
      console.log(`[scheduler] SMM filter skip: ${item.title.slice(0, 72)}`);
      continue;
    }
    chosen = { item, post };
    break;
  }

  if (!chosen) {
    console.log("[scheduler] Нет новых RSS или все кандидаты отсеяны фильтром за один тик.");
    return;
  }

  const { item, post } = chosen;
  if (post.source === "filter_skip") {
    return;
  }

  const body = post.text.length > 4000 ? `${post.text.slice(0, 3997)}…` : post.text;

  if (modUid != null) {
    try {
      await d.prisma.rssDraftHold.create({ data: { dedupeKey: item.dedupeKey } });
    } catch (e) {
      console.error("[scheduler] rssDraftHold create:", e);
      return;
    }
    await saveModerationDraft(d.prisma, {
      bodyText: post.text,
      sourceKind: "rss",
      rssDedupeKey: item.dedupeKey,
      rssFeedUrl: item.feedUrl,
      rssTitle: item.title,
      rssLink: item.link,
    });
    try {
      await sendDraftToModeratorTelegram(d.telegram, modUid, post.text);
    } catch (e) {
      console.error("[scheduler] Не удалось отправить черновик модератору — откат резерва RSS:", e);
      await d.prisma.rssDraftHold.delete({ where: { dedupeKey: item.dedupeKey } }).catch(() => {});
      await clearModerationDraft(d.prisma);
      return;
    }
    console.log(`[scheduler] RSS-черновик на модерации (${post.source}), лента=${item.feedUrl.slice(0, 48)}…`);
    return;
  }

  try {
    for (const target of targets) {
      await d.telegram.sendMessage(
        target.chatId,
        body,
        postThreadOptsForChat(String(target.chatId), d.env),
      );
    }
  } catch (e) {
    console.error("[scheduler] sendMessage:", e);
    return;
  }

  await rememberPublishedPostFingerprint(d.prisma, post.text);

  await d.prisma.postedFeedItem.create({
    data: {
      dedupeKey: item.dedupeKey,
      feedUrl: item.feedUrl,
      title: item.title,
      link: item.link || null,
    },
  });

  await d.prisma.contentConfig.update({
    where: { id: 1 },
    data: { lastAutoPostAt: new Date() },
  });

  console.log(
    `[scheduler] Автопост отправлён (${post.source}), лента=${item.feedUrl.slice(0, 48)}…`,
  );
}

export function startContentScheduler(deps: SchedulerDeps): NodeJS.Timeout {
  return setInterval(() => {
    void runContentSchedulerTick(deps).catch((e) => {
      console.error("[scheduler] Необработанная ошибка тика:", e);
    });
  }, TICK_MS);
}
