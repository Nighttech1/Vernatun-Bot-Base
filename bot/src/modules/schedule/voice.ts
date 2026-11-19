import telegramFetch from "node-fetch";
import type { Telegram } from "telegraf";
import type { AiEnvKeys } from "../../llm/keys.js";
import { createTelegramProxyAgent } from "../../telegram/proxy.js";

export const SCHEDULE_VOICE_MAX_SECONDS = 90;
export const SCHEDULE_VOICE_MAX_BYTES = 10 * 1024 * 1024;
export type ScheduleVoice = { file_id: string; duration: number; file_size?: number; mime_type?: string };
type Download = { ok: boolean; headers: { get(name: string): string | null }; body: AsyncIterable<Buffer | Uint8Array> | null };
export type ScheduleVoiceDependencies = { download?: (url: URL) => Promise<Download>; fetchImpl?: typeof fetch; language?: "ru" | "en" };

export function validateScheduleVoice(voice: ScheduleVoice): { mime: string; extension: string } {
  if (!voice || typeof voice.file_id !== "string" || !voice.file_id || voice.file_id.length > 500 || !Number.isFinite(voice.duration) || voice.duration <= 0 || voice.duration > SCHEDULE_VOICE_MAX_SECONDS || (voice.file_size !== undefined && (!Number.isFinite(voice.file_size) || voice.file_size <= 0 || voice.file_size > SCHEDULE_VOICE_MAX_BYTES))) throw new Error("Пришлите голосовое сообщение до 90 секунд и 10 МБ или напишите изменение текстом.");
  const mime = voice.mime_type || "audio/ogg";
  const extension = ({ "audio/ogg": "ogg", "audio/opus": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/x-m4a": "m4a" } as Record<string, string>)[mime];
  if (!extension) throw new Error("Этот формат голосового не поддерживается. Пришлите обычное голосовое Telegram или текст.");
  return { mime, extension };
}

/** Read a Telegram voice into bounded memory; no audio/token URLs are persisted or logged. */
export async function transcribeScheduleVoice(telegram: Pick<Telegram, "getFileLink">, voice: ScheduleVoice, keys: AiEnvKeys, proxyUrl?: string | null, deps: ScheduleVoiceDependencies = {}): Promise<string> {
  const format = validateScheduleVoice(voice);
  // Official multipart endpoint/model: https://polza.ai/collections/stt . No provider retry/fallback.
  const provider = keys.polzaApiKey ? { url: "https://polza.ai/api/v1/audio/transcriptions", key: keys.polzaApiKey, model: "openai/whisper-large-v3-turbo" } : keys.openaiApiKey ? { url: "https://api.openai.com/v1/audio/transcriptions", key: keys.openaiApiKey, model: "whisper-1" } : null;
  if (!provider) throw new Error("Распознавание голоса ещё не подключено. Напишите изменение текстом.");
  let audio: Buffer;
  try {
    const url = await telegram.getFileLink(voice.file_id);
    if (url.protocol !== "https:" || url.hostname !== "api.telegram.org" || url.port || url.username || url.password || url.search || url.hash || !/^\/file\/bot[^/]+\/[A-Za-z0-9_./-]+$/.test(url.pathname) || url.pathname.split("/").includes("..")) throw new Error("file_url");
    const response = deps.download ? await deps.download(url) : await telegramFetch(url.href, { agent: createTelegramProxyAgent(proxyUrl), timeout: 45000, size: SCHEDULE_VOICE_MAX_BYTES, redirect: "error" }) as unknown as Download;
    if (!response.ok || !response.body) throw new Error("download");
    const length = Number(response.headers.get("content-length") || 0);
    if (length > SCHEDULE_VOICE_MAX_BYTES) throw new Error("size");
    const chunks: Buffer[] = []; let bytes = 0;
    for await (const chunk of response.body) { bytes += chunk.byteLength; if (bytes > SCHEDULE_VOICE_MAX_BYTES) throw new Error("size"); chunks.push(Buffer.from(chunk)); }
    if (bytes < 16) throw new Error("empty_audio");
    audio = Buffer.concat(chunks);
    // Telegram voice is Ogg/Opus by default; reject disguised binary files before sending a paid request.
    if (format.extension === "ogg" && audio.toString("ascii", 0, 4) !== "OggS") throw new Error("not_ogg");
  } catch { throw new Error("Не удалось скачать голосовое сообщение безопасно. Таблица не менялась; напишите изменение текстом."); }
  try {
    const form = new FormData();
    form.set("model", provider.model); form.set("language", deps.language ?? "ru"); form.set("response_format", "json");
    form.set("file", new Blob([new Uint8Array(audio)], { type: format.mime }), `schedule-voice.${format.extension}`);
    const response = await (deps.fetchImpl ?? fetch)(provider.url, { method: "POST", headers: { Authorization: `Bearer ${provider.key}` }, body: form, signal: AbortSignal.timeout(60000) });
    const text = await response.text();
    if (!response.ok || text.length > 40000) throw new Error("asr");
    const parsed = JSON.parse(text) as { text?: unknown };
    if (typeof parsed.text !== "string" || !parsed.text.trim() || parsed.text.length > 3000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(parsed.text)) throw new Error("transcript");
    return parsed.text.trim();
  } catch { throw new Error("Не удалось распознать голос. Таблица не менялась; повторите голосовое или напишите изменение текстом."); }
  finally { audio.fill(0); }
}
