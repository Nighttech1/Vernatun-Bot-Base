/** Лимит подписи к фото/медиа в Telegram API (символы после парсинга entities). */
export const TELEGRAM_PHOTO_CAPTION_MAX = 1024;

/** Лимит обычного текстового сообщения. */
export const TELEGRAM_MESSAGE_MAX = 4096;

export const PHOTO_CAPTION_OVERFLOW_HINT =
  "📋 Полный текст — в следующем сообщении (лимит подписи к фото Telegram — 1024 символа).";

export function chunkTelegramText(s: string, max = TELEGRAM_MESSAGE_MAX): string[] {
  if (s.length <= max) return [s];
  const out: string[] = [];
  for (let i = 0; i < s.length; i += max) {
    out.push(s.slice(i, i + max));
  }
  return out;
}

export type PhotoCaptionPlan =
  | { mode: "caption"; caption: string }
  | { mode: "split"; photoCaption: string; bodyParts: string[] };

/**
 * Если текст ≤ 1024 — кладём в caption целиком.
 * Иначе — короткая подпись к фото + полное тело отдельными сообщениями (без обрезки).
 */
export function planPhotoWithText(
  fullText: string,
  opts?: { overflowPhotoCaption?: string },
): PhotoCaptionPlan {
  if (fullText.length <= TELEGRAM_PHOTO_CAPTION_MAX) {
    return { mode: "caption", caption: fullText };
  }
  return {
    mode: "split",
    photoCaption: opts?.overflowPhotoCaption ?? PHOTO_CAPTION_OVERFLOW_HINT,
    bodyParts: chunkTelegramText(fullText),
  };
}
