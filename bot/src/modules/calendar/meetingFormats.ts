const conversationDescription =
  "На встрече обсуждаем заданную тему по-армянски в мини-группах. Время от времени меняемся собеседниками и продолжаем разговор в новом составе. Делимся мнениями, задаём друг другу вопросы и рассказываем истории из своего опыта.";

const previousConversationDescription =
  "На встрече говорим по-армянски в мини-группах и периодически меняемся собеседниками. Ведущие предлагают вопросы и задания для разговора и помогают подобрать слова, если нужно.";

export const meetingFormats = {
  talk: { slug: "conversation", title: "Разговорный клуб" },
  dance: { slug: "dance", title: "Танцы" },
  volleyball: { slug: "volleyball", title: "Волейбол" },
  tablegames: { slug: "tablegames", title: "Настольные игры" },
} as const;

export function meetingFormatDescription(slug: string, description: string): string {
  if (slug !== meetingFormats.talk.slug) return description;
  const details = description.trim().replace(previousConversationDescription, "").replace(conversationDescription, "").trim();
  return [conversationDescription, details].filter(Boolean).join("\n\n");
}
