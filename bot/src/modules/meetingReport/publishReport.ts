import type { Telegram } from "telegraf";
import type { EnvShape } from "../../env.js";
import {
  chunkTelegramText,
  planPhotoWithText,
  TELEGRAM_PHOTO_CAPTION_MAX,
} from "../shared/telegramLongCaption.js";
import {
  formatPublishDestinationsHint,
  resolveChannelOnlyDestination,
} from "../shared/publishTargets.js";
import type { ReportMediaItem } from "./types.js";

export type PublishReportResult =
  | { ok: true; channelId: string; warnings?: string }
  | { ok: false; error: string };

function buildMediaGroupPayload(media: ReportMediaItem[], caption: string) {
  return media.map((m, i) => {
    const base =
      m.kind === "video"
        ? ({ type: "video" as const, media: m.fileId })
        : ({ type: "photo" as const, media: m.fileId });
    if (i === 0 && caption) {
      return { ...base, caption };
    }
    return base;
  });
}

/**
 * Публикация отчёта о встрече — только в TELEGRAM_CHANNEL_ID (не в чаты клуба).
 */
export async function publishMeetingReportToChannel(
  telegram: Telegram,
  env: EnvShape,
  media: ReportMediaItem[],
  reportText: string,
): Promise<PublishReportResult> {
  const dest = resolveChannelOnlyDestination(env);
  if (!dest.channelId) {
    return {
      ok: false,
      error: "Не задан TELEGRAM_CHANNEL_ID — отчёт публикуется только в канал.",
    };
  }
  if (media.length === 0) {
    return { ok: false, error: "Нет фото/видео для публикации." };
  }

  const text = reportText.trim();
  if (!text) return { ok: false, error: "Пустой текст отчёта." };

  const channelId = dest.channelId;
  const warnings: string[] = [];

  try {
    if (media.length === 1) {
      const item = media[0]!;
      const plan = planPhotoWithText(text);
      if (item.kind === "video") {
        await telegram.sendVideo(channelId, item.fileId, {
          caption: plan.mode === "caption" ? plan.caption : plan.photoCaption,
        });
      } else {
        await telegram.sendPhoto(channelId, item.fileId, {
          caption: plan.mode === "caption" ? plan.caption : plan.photoCaption,
        });
      }
      if (plan.mode === "split") {
        for (const part of plan.bodyParts) {
          await telegram.sendMessage(channelId, part);
        }
      }
    } else {
      const caption =
        text.length <= TELEGRAM_PHOTO_CAPTION_MAX
          ? text
          : "📋 Полный текст отчёта — в следующем сообщении.";
      const payload = buildMediaGroupPayload(media, caption);
      await telegram.sendMediaGroup(channelId, payload);
      if (text.length > TELEGRAM_PHOTO_CAPTION_MAX) {
        for (const part of chunkTelegramText(text)) {
          await telegram.sendMessage(channelId, part);
        }
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `канал (${channelId}): ${msg}` };
  }

  return {
    ok: true,
    channelId,
    warnings: warnings.length ? warnings.join("; ") : undefined,
  };
}

export function meetingReportPublishHint(env: EnvShape): string {
  return formatPublishDestinationsHint(resolveChannelOnlyDestination(env));
}
