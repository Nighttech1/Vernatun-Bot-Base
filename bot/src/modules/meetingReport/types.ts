export type ReportMediaKind = "photo" | "video";

export type ReportMediaItem = {
  kind: ReportMediaKind;
  fileId: string;
};

export type MeetingReportDraftState = {
  adminUserId: number;
  media: ReportMediaItem[];
  reportText: string;
  /** Текст последнего анонса (контекст; может остаться даже при ручной теме). */
  announceTheme: string;
  /** Тема, которой руководствуется ИИ при генерации текста. */
  topic: string;
  /** true — тему задал админ кнопкой «Изменить тему». */
  topicIsManual: boolean;
  /** Сообщение с кнопками префлайта. */
  controlsMessageId: number | null;
};

export const MEETING_REPORT_MEDIA_MAX = 10;

/** Запасной финал (благодарность + драйв), если модель не дала 4-й блок. */
export const DEFAULT_REPORT_CLOSING =
  "Спасибо всем, кто пришел! Дальше — только больше, следите за анонсами 🔥";

/** @deprecated имя оставлено для совместимости импортов. */
export const DEFAULT_REPORT_THANKS = DEFAULT_REPORT_CLOSING;
