import type { AiEnvKeys } from "./keys.js";
import { DEFAULT_LLM_CHAT_MODEL } from "./models.js";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type CompletionOk = { ok: true; content: string; provider: "openai" | "polza" };
export type CompletionErr = { ok: false; error: string; provider: "openai" | "polza" };
export type CompletionResult = CompletionOk | CompletionErr;

export type CompletionOptions = {
  messages: ChatMessage[];
  max_tokens: number;
  temperature?: number;
  /** Перекрывает LLM_CHAT_MODEL / умолчание для этого вызова. */
  model?: string | null;
  /** Optional bounded deadline for interactive handlers; existing callers keep their behavior. */
  timeoutMs?: number;
};

/** Части user-сообщения для vision (Polza / OpenAI-совместимый chat). */
export type MultimodalContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export type FlexibleChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | MultimodalContentPart[] }
  | { role: "assistant"; content: string };

function normalizeAssistantContent(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (Array.isArray(raw)) {
    const parts = raw as Array<{ type?: string; text?: string }>;
    return parts
      .map((p) => (p?.type === "text" && typeof p.text === "string" ? p.text : ""))
      .join("")
      .trim();
  }
  return "";
}

/**
 * Chat completions на Polza с явным id модели (в т.ч. vision: `content` массив с image_url).
 */
export async function runPolzaChat(
  polzaApiKey: string,
  model: string,
  messages: FlexibleChatMessage[],
  opts: { max_tokens: number; temperature?: number },
): Promise<CompletionResult> {
  const temperature = opts.temperature ?? 0.4;
  const url = "https://polza.ai/api/v1/chat/completions";

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${polzaApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: opts.max_tokens,
      temperature,
    }),
  });

  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, error: `HTTP ${res.status}, не JSON: ${text.slice(0, 200)}`, provider: "polza" };
  }

  if (!res.ok) {
    const errMsg =
      typeof data === "object" && data !== null && "error" in data
        ? JSON.stringify((data as { error: unknown }).error)
        : text.slice(0, 300);
    return { ok: false, error: `HTTP ${res.status}: ${errMsg}`, provider: "polza" };
  }

  const choices = (data as { choices?: Array<{ message?: { content?: unknown } }> }).choices;
  const content = normalizeAssistantContent(choices?.[0]?.message?.content);
  if (!content) {
    return { ok: false, error: "Пустой ответ модели", provider: "polza" };
  }
  return { ok: true, content, provider: "polza" };
}

/**
 * Унифицированный вызов chat/completions (OpenAI или Polza).
 */
export async function runChatCompletion(
  keys: AiEnvKeys,
  opts: CompletionOptions,
): Promise<CompletionResult> {
  const temperature = opts.temperature ?? 0.7;
  let url: string;
  let apiKey: string;
  let model: string;
  let provider: "openai" | "polza";

  const override = (opts.model ?? keys.chatModel)?.trim();

  if (keys.openaiApiKey) {
    url = "https://api.openai.com/v1/chat/completions";
    apiKey = keys.openaiApiKey;
    model = override || DEFAULT_LLM_CHAT_MODEL;
    provider = "openai";
  } else if (keys.polzaApiKey) {
    url = "https://polza.ai/api/v1/chat/completions";
    apiKey = keys.polzaApiKey;
    model = override || DEFAULT_LLM_CHAT_MODEL;
    provider = "polza";
  } else {
    return { ok: false, error: "Нет ключа API", provider: "openai" };
  }

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: opts.messages,
      max_tokens: opts.max_tokens,
      temperature,
    }),
    ...(opts.timeoutMs == null ? {} : { signal: AbortSignal.timeout(opts.timeoutMs) }),
  });

  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, error: `HTTP ${res.status}, не JSON: ${text.slice(0, 200)}`, provider };
  }

  if (!res.ok) {
    const errMsg =
      typeof data === "object" && data !== null && "error" in data
        ? JSON.stringify((data as { error: unknown }).error)
        : text.slice(0, 300);
    return { ok: false, error: `HTTP ${res.status}: ${errMsg}`, provider };
  }

  const choices = (data as { choices?: Array<{ message?: { content?: string } }> }).choices;
  const content = choices?.[0]?.message?.content?.trim() ?? "";
  if (!content) {
    return { ok: false, error: "Пустой ответ модели", provider };
  }
  return { ok: true, content, provider };
}
