import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { VOCAB_POST_INTRO_DEFAULT_PROMPT } from "../../llm/vocabPostIntroPrompt.js";
import type { VocabWordEntry } from "./vocabWord.js";
import { resolveAnnouncementTopic } from "../broadcaster/announcementTopic.js";

const KIND = "vocab-generation";
export type SubscriptionVocabResult = { ok: true; jobId: string; topicTitle: string; postIntro: string; words: VocabWordEntry[]; photo: Buffer } | { ok: false; error: string };
export type SubscriptionVocabOptions = { topicTitle?: string | null; queueRoot?: string; timeoutMs?: number; pollMs?: number; signal?: AbortSignal };

export function validCyrillicPronunciation(value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 160 && /[А-Яа-яЁё]/u.test(value) && /^[А-Яа-яЁё\s’'ʼ.,!?—–:;\-\u0301]+$/u.test(value) && !/[\x00-\x1f\x7f\u2028\u2029]/u.test(value);
}

export function validSubscriptionWords(value: unknown): value is VocabWordEntry[] {
  if (!Array.isArray(value) || value.length !== 8) return false;
  const hy = new Set<string>(), ru = new Set<string>();
  return value.every((w, i) => {
    if (!w || typeof w.armenian_word !== "string" || typeof w.russian_translation !== "string" || !validCyrillicPronunciation(w.transcription)) return false;
    const a = w.armenian_word, r = w.russian_translation;
    if (!a.trim() || !r.trim() || a !== a.trim() || r !== r.trim() || a.length > 120 || r.length > 120 || /[\x00-\x1f\x7f\u2028\u2029]/u.test(a + r) || !/[Ա-Ֆա-ֆ]/u.test(a) || !/[А-Яа-яЁё]/u.test(r)) return false;
    if (i < 4 ? /\s/u.test(a) : a.split(/\s+/u).length < 2) return false;
    const an = a.normalize("NFC").toLowerCase(), rn = r.normalize("NFC").toLowerCase();
    if (hy.has(an) || ru.has(rn)) return false;
    hy.add(an); ru.add(rn); return true;
  });
}

/** Filesystem IPC only. No API credentials or bot token enter the request. */
export async function generateSubscriptionVocab(announceText: string, publishedAt: string, options: SubscriptionVocabOptions = {}): Promise<SubscriptionVocabResult> {
  const topicTitle = resolveAnnouncementTopic(announceText, options.topicTitle);
  if (!topicTitle) return { ok: false, error: "В опубликованном анонсе не сохранено точное название темы. Опубликуйте анонс с явной строкой «Тема: …»; карточка не будет придумывать заголовок." };
  const configured = options.queueRoot ?? process.env.VERNATUN_ANNOUNCE_QUEUE_DIR?.trim() ?? "/var/lib/vernatun-announce";
  if (!path.isAbsolute(configured) || !announceText.trim() || announceText.length > 8000 || !Number.isFinite(Date.parse(publishedAt))) return { ok: false, error: "Не найден корректный опубликованный анонс для карточки." };
  const root = path.resolve(configured), id = randomUUID();
  let queued = false, settled = false;
  try {
    if (options.signal?.aborted) return { ok: false, error: "Создание карточки отменено." };
    const status = JSON.parse(await fs.readFile(path.join(root, "worker-status.json"), "utf8"));
    if (status.version !== 1 || status.ready !== true || !Number.isFinite(status.updatedAt) || Date.now() - status.updatedAt > 45_000 || status.updatedAt > Date.now() + 5000) return { ok: false, error: "Генератор по подписке ChatGPT не готов. Платный API не используется." };
    const queue = path.join(root, "queue");
    if ((await fs.readdir(queue)).filter(x => x.endsWith(".json")).length >= 10) return { ok: false, error: "Очередь генератора заполнена. Попробуйте позже." };
    const job = { version: 1, id, kind: KIND, createdAt: Date.now(), announceText, publishedAt, topicTitle, introPrompt: VOCAB_POST_INTRO_DEFAULT_PROMPT };
    const temporary = path.join(queue, `.${id}.tmp`);
    await fs.writeFile(temporary, JSON.stringify(job), { flag: "wx", mode: 0o660 });
    await fs.rename(temporary, path.join(queue, `${id}.json`)); queued = true;
    const resultFile = path.join(root, "results", `${id}.json`), deadline = Date.now() + (options.timeoutMs ?? 12 * 60_000);
    while (Date.now() < deadline) {
      if (options.signal?.aborted) return { ok: false, error: "Создание карточки отменено." };
      let result;
      try {
        const stat = await fs.lstat(resultFile);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 100_000) throw new Error("invalid_result");
        result = JSON.parse(await fs.readFile(resultFile, "utf8"));
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (result) {
        if (result.version !== 1 || result.id !== id) throw new Error("mismatched_result");
        settled = true;
        if (result.ok !== true) return { ok: false, error: "Генератор не создал карточку. Платный API и старые картинки не использовались. Попробуйте снова." };
        if (result.kind !== KIND || result.builtInImageGeneration !== true || result.photoFile !== `${id}.photo.png` || !validSubscriptionWords(result.words) || result.topicTitle !== topicTitle) throw new Error("invalid_vocab_result");
        const photoPath = path.join(root, "results", result.photoFile), stat = await fs.lstat(photoPath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1000 || stat.size > 20 * 1024 * 1024) throw new Error("invalid_photo");
        const photo = await fs.readFile(photoPath), meta = await sharp(photo, { limitInputPixels: 40_000_000 }).metadata();
        if (meta.format !== "png" || (meta.width ?? 0) < 512 || (meta.height ?? 0) < 512) throw new Error("invalid_photo");
        if (options.signal?.aborted) return { ok: false, error: "Создание карточки отменено." };
        // Older workers may return an image without copy. Keep that card usable.
        const intro = result.postIntro;
        const postIntro = typeof intro === "string" && intro.length >= 12 && intro.length <= 220 &&
          /[А-Яа-яЁё]/u.test(intro) && /^[^.!?…\r\n<>]+[.!?]$/u.test(intro) && !/https?:\/\//iu.test(intro)
          ? intro : "Ловите слова к нашей встрече — выбирайте любимое и пускайте в разговор!";
        return { ok: true, jobId: id, topicTitle: result.topicTitle, postIntro, words: result.words, photo };
      }
      await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 1000));
    }
    return { ok: false, error: "Время ожидания генератора истекло. Создайте карточку заново." };
  } catch { return { ok: false, error: "Генератор по подписке недоступен или вернул некорректную карточку. Платный API не использовался." }; }
  finally {
    if (queued && !settled) await fs.writeFile(path.join(root, "queue", `${id}.cancel`), "cancelled", { mode: 0o660 }).catch(() => {});
  }
}

