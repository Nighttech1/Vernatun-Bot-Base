export type AiEnvKeys = {
  openaiApiKey: string;
  polzaApiKey: string;
  /** Необязательно: id модели чата (LLM_CHAT_MODEL), иначе встроенные умолчания. */
  chatModel?: string | null;
  /** Необязательно: id модели картинок Polza Media / OpenAI Images (LLM_IMAGE_MODEL). */
  imageModel?: string | null;
};

/** Собрать ключи для вызовов нейросети из настроек бота. */
export function buildAiKeys(env: {
  openaiApiKey: string;
  polzaApiKey: string;
  llmChatModel: string | null;
  llmImageModel: string | null;
}): AiEnvKeys {
  return {
    openaiApiKey: env.openaiApiKey,
    polzaApiKey: env.polzaApiKey,
    chatModel: env.llmChatModel,
    imageModel: env.llmImageModel,
  };
}
