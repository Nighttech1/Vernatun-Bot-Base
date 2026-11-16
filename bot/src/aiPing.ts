import { runChatCompletion } from "./llm/chatCompletion.js";
import type { AiEnvKeys } from "./llm/keys.js";

export type { AiEnvKeys };

export type AiPingOk = { ok: true; provider: "openai" | "polza"; sample: string };
export type AiPingErr = { ok: false; provider: "openai" | "polza"; error: string };
export type AiPingResult = AiPingOk | AiPingErr;

/**
 * Проверяет доступность API: сначала OpenAI (если задан ключ), иначе Polza.
 */
export async function pingAi(keys: AiEnvKeys): Promise<AiPingResult> {
  const r = await runChatCompletion(keys, {
    messages: [{ role: "user", content: "Ответь одним словом: ОК" }],
    max_tokens: 8,
    temperature: 0,
  });
  if (r.ok) {
    return { ok: true, provider: r.provider, sample: r.content.slice(0, 80) };
  }
  return { ok: false, provider: r.provider, error: r.error };
}
