import type { PrismaClient } from "@prisma/client";
import type { AiEnvKeys } from "../llm/keys.js";
import { runChatCompletion } from "../llm/chatCompletion.js";
import { buildClubPostSystemPrompt, buildNewsModuleSystemPrompt } from "./promptBuilder.js";
import { isRecentDuplicatePost } from "./postFingerprint.js";

export type GeneratedPost =
  | { source: "llm"; text: string; provider: "openai" | "polza" }
  | { source: "stub"; text: string; llmError?: string }
  /** Модель отклонила материал по SMM-фильтру; пользователю не показываем, только следующий RSS. */
  | { source: "filter_skip" };

/** Убирает типичные галлюцинации вида [Image prompt: ...], которые Telegram не показывает как картинку. */
export function stripImagePromptArtifacts(text: string): string {
  return text
    .replace(/\s*\[Image prompt:\s*[^\]]+\]\s*/gi, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type GenerateClubPostOptions = {
  /** Доп. инструкции из БД (панель бота). */
  promptAppend?: string | null;
  /** Доп. строка в user-сообщение (анти-дубликат и т.п.). */
  antiDuplicateHint?: string | null;
  temperature?: number;
  /**
   * `news_smm` — правила из News_module (RSS, планировщик, демо).
   * `club` — прежний универсальный модераторский стиль (редко).
   */
  promptProfile?: "club" | "news_smm";
};

/**
 * Генерирует текст поста для чата: вызов LLM; при ошибке — заглушка, бот не падает.
 * `draftText` — только реальный материал (например тело из RSS), без вымышленных «демо-тем».
 */
function isSkipNotActionableModelReply(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  const firstLine = t.split(/\r?\n/)[0]?.trim() ?? t;
  return firstLine === "SKIP_NOT_ACTIONABLE" || firstLine.startsWith("SKIP_NOT_ACTIONABLE");
}

export async function generateClubPost(
  keys: AiEnvKeys,
  draftText: string,
  options?: GenerateClubPostOptions,
): Promise<GeneratedPost> {
  const trimmedDraft = draftText.trim();
  if (!trimmedDraft) {
    console.error("[content] Пустой черновик — генерация пропущена");
    return {
      source: "stub",
      text: "⚠️ Черновик пустой — нечего переписывай для поста. Добавьте RSS или проверьте ленту.",
    };
  }
  const profile = options?.promptProfile ?? "club";
  const isNews = profile === "news_smm";

  let userContent: string;
  if (isNews) {
    userContent =
      `Черновик из RSS (исходный материал):\n\n${trimmedDraft}\n\n` +
      `Сначала примени СТРОГИЙ ФИЛЬТР из system prompt. ` +
      `Если не подходит — только строка SKIP_NOT_ACTIONABLE. ` +
      `Если подходит — напиши готовый пост для Telegram целиком: своими словами, по обязательной структуре, без копирования формулировок источника. ` +
      `Все URL из черновика передай полностью (https://…). Без Markdown-ссылок [текст](url).`;
  } else {
    userContent =
      `Черновик материала:\n\n${trimmedDraft}\n\n` +
      `Сделай из этого пост для чата клуба по правилам выше. ` +
      `Если в черновике есть ссылки — они обязаны попасть в итоговый текст (полными URL). ` +
      `Если ссылок в черновике нет — не выдумывай URL; укажи это одной честной фразой в конце, как в системных правилах.`;
  }
  const extra = options?.antiDuplicateHint?.trim();
  if (extra) {
    userContent += `\n\nДополнительно:\n${extra}`;
  }
  const system = isNews
    ? buildNewsModuleSystemPrompt(options?.promptAppend)
    : buildClubPostSystemPrompt(options?.promptAppend);

  const r = await runChatCompletion(keys, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: userContent },
    ],
    max_tokens: isNews ? 1200 : 900,
    temperature: options?.temperature ?? (isNews ? 0.72 : 0.65),
  });

  if (r.ok) {
    const raw = stripImagePromptArtifacts(r.content);
    if (isNews && isSkipNotActionableModelReply(raw)) {
      return { source: "filter_skip" };
    }
    return { source: "llm", text: raw.trim(), provider: r.provider };
  }

  console.error("[content] LLM недоступен, заглушка:", r.error);
  const stub =
    "⚠️ Нейросеть сейчас недоступна, показываю черновик без обработки.\n\n" +
    trimmedDraft +
    "\n\nКак вам такая тема — обсудим в чате?";
  return { source: "stub", text: stub, llmError: r.error };
}

/**
 * Несколько попыток генерации, если отпечаток текста совпал с недавними опубликованными постами.
 */
export async function generateUniqueClubPost(
  prisma: PrismaClient,
  keys: AiEnvKeys,
  draftText: string,
  options?: GenerateClubPostOptions,
  maxAttempts = 3,
): Promise<GeneratedPost> {
  const profile = options?.promptProfile ?? "news_smm";
  const baseTemp = options?.temperature ?? (profile === "news_smm" ? 0.72 : 0.65);
  let last: GeneratedPost | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const antiDuplicateHint =
      attempt === 0
        ? options?.antiDuplicateHint ?? null
        : profile === "news_smm"
          ? "КРИТИЧНО: текст слишком похож на недавний пост (лид, структура блоков). Сохрани факты и ссылки из черновика, но полностью переформулируй каждый абзац и смени порядок акцентов; не копируй формулировки прошлого варианта."
          : "КРИТИЧНО: вариант слишком похож на недавний пост клуба (те же вступление/структура). Полностью смени первые предложения, порядок мыслей и формулировки; сохрани только проверяемые факты из черновика.";
    const temperature = baseTemp + attempt * 0.12;
    last = await generateClubPost(keys, draftText, {
      ...options,
      promptProfile: profile,
      antiDuplicateHint,
      temperature: Math.min(0.95, temperature),
    });
    if (last.source === "filter_skip") {
      return last;
    }
    const dup = await isRecentDuplicatePost(prisma, last.text);
    if (!dup) return last;
    console.warn(`[content] Отпечаток совпал с недавним постом, попытка ${attempt + 1}/${maxAttempts}`);
  }
  return last!;
}

/**
 * Правка уже сгенерированного поста по замечаниям редактора (в личке с ботом).
 */
export async function reviseClubPost(
  keys: AiEnvKeys,
  currentPost: string,
  feedback: string,
  options?: Pick<GenerateClubPostOptions, "promptAppend" | "temperature" | "promptProfile">,
): Promise<GeneratedPost> {
  const profile = options?.promptProfile ?? "news_smm";
  const system =
    profile === "news_smm"
      ? buildNewsModuleSystemPrompt(options?.promptAppend)
      : buildClubPostSystemPrompt(options?.promptAppend);
  const userContent =
    `Сейчас такой пост для чата клуба:\n\n${currentPost}\n\n---\n\n` +
    `Замечания редактора (выполни их; сохрани стиль и структуру новостного модуля если это пост «куда сходить»: лид, суть, детали, строка «Подробнее можно прочитать здесь:»+URL, открытый вопрос; абзацы короткие):\n${feedback}\n\n` +
    `Верни полностью обновлённый текст одним сообщением. ` +
    `Сохрани все уже имеющиеся в посте URL (https://…) без изменений; если замечание требует ссылку на первоисточник — добавь только реальный URL из замечания или из исходного черновика, не выдумывай домены.`;

  const r = await runChatCompletion(keys, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: userContent },
    ],
    max_tokens: profile === "news_smm" ? 1200 : 950,
    temperature: options?.temperature ?? 0.55,
  });

  if (r.ok) {
    return { source: "llm", text: stripImagePromptArtifacts(r.content), provider: r.provider };
  }

  console.error("[content] Правка поста: LLM недоступен:", r.error);
  const stub =
    "⚠️ Нейросеть сейчас недоступна, правку применить не удалось. Текст без изменений:\n\n" + currentPost;
  return { source: "stub", text: stub, llmError: r.error };
}
