/** Подпись внизу постера, если админ не указал свою. */
export const DEFAULT_ANNOUNCE_FOOTER = "ՍՊԱՍՈՒՄ ԵՆՔ ՔԵԶ!";

export type AnnounceLlmJson = {
  post_text: string;
  title: string;
  subtitle: string;
  date: string;
  time: string;
  location: string;
  /** Подпись внизу постера (из JSON /draft_post). */
  footer: string;
};

/** Данные для сборки постера 1080×1350 (модуль 1). */
export type PromoImageData = {
  title: string;
  subtitle: string;
  date: string;
  time: string;
  location: string;
  footer: string;
  bg_filename?: string;
};

export type AnnounceDraftState = {
  kind: "announce";
  adminUserId: number;
  preflightMessageId: number;
  postText: string;
  imagePng: Buffer;
  fields: AnnounceLlmJson;
  /** Исходный бриф админа (с «фон N», «в описании…»). */
  sourceBrief: string;
  /** Номер фона из брифа; сохраняется для перегенерации. */
  bgNumber: number | null;
  bgFilename?: string;
  generationProvider?: "codex-subscription";
  artDirectorReview?: { verdict: "approve" | "remarks" | "unavailable"; remarks: string[] };
};

/** Publication approval is impossible for a new poster until real visual review passes. */
export function canApproveAnnounceDraft(draft: Pick<AnnounceDraftState, "generationProvider" | "artDirectorReview">): boolean {
  return draft.generationProvider !== "codex-subscription" ||
    (draft.artDirectorReview?.verdict === "approve" && draft.artDirectorReview.remarks.length === 0);
}

export function announceFieldsToPromoData(
  fields: AnnounceLlmJson,
  bgFilename?: string,
): PromoImageData {
  return {
    title: fields.title,
    subtitle: fields.subtitle,
    date: fields.date,
    time: fields.time,
    location: fields.location,
    footer: fields.footer,
    bg_filename: bgFilename,
  };
}
