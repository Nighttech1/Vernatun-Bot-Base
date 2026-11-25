import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { finalizeAnnounceFields, parseAnnounceJson } from "./generateAnnounce.js";
import { stripSheetNoteFromBrief } from "./fetchAnnouncementSheet.js";
import type { AnnounceLlmJson } from "./types.js";

export const SUBSCRIPTION_QUEUE_ROOT = "/var/lib/vernatun-announce";
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
const inflightByAdmin = new Set<number>();

export function usesSubscriptionAnnouncePhoto(): boolean {
  const provider = process.env.ANNOUNCE_IMAGE_PROVIDER?.trim() || "legacy";
  if (!["legacy", "codex-subscription"].includes(provider)) {
    throw new Error("ANNOUNCE_IMAGE_PROVIDER: expected legacy or codex-subscription");
  }
  return provider === "codex-subscription";
}

export type SubscriptionPhotoOptions = {
  queueRoot?: string;
  timeoutMs?: number;
  pollMs?: number;
  signal?: AbortSignal;
  revisionRemarks?: string[];
};

/** Fresh per-request jobs; no token or API key is sent to the isolated worker. */
export async function generateSubscriptionAnnouncePhoto(
  adminUserId: number,
  brief: string,
  systemPrompt: string,
  options: SubscriptionPhotoOptions = {},
): Promise<
  | { ok: true; data: AnnounceLlmJson; photo: Buffer; jobId: string; layoutId?: string }
  | { ok: false; error: string }
> {
  if (options.signal?.aborted) return { ok: false, error: "Генерация анонса отменена." };
  if (inflightByAdmin.has(adminUserId)) {
    return { ok: false, error: "Ваш анонс уже создаётся. Дождитесь готового превью." };
  }
  const configuredRoot = options.queueRoot ?? (process.env.VERNATUN_ANNOUNCE_QUEUE_DIR?.trim() || SUBSCRIPTION_QUEUE_ROOT);
  if (!path.isAbsolute(configuredRoot)) return { ok: false, error: "Некорректный каталог очереди AI-анонсов." };
  const root = path.resolve(configuredRoot);
  const timeoutMs = options.timeoutMs ?? 12 * 60_000;
  const pollMs = options.pollMs ?? 1500;
  if (!brief.trim() || brief.length > 20_000 || systemPrompt.length > 40_000) {
    return { ok: false, error: "Некорректный или слишком длинный бриф анонса." };
  }
  const id = randomUUID();
  let queued = false;
  let settled = false;
  inflightByAdmin.add(adminUserId);
  try {
    const status = JSON.parse(await fs.readFile(path.join(root, "worker-status.json"), "utf8"));
    if (status.version !== 1 || status.ready !== true || !Number.isFinite(status.updatedAt) ||
        Date.now() - status.updatedAt > 45_000 || status.updatedAt > Date.now() + 5000) {
      return { ok: false, error: "Генератор фото по подписке ещё не готов. Нужны работающий worker и вход в ChatGPT на сервере." };
    }
    const queue = path.join(root, "queue");
    if ((await fs.readdir(queue)).filter((x) => x.endsWith(".json")).length >= 10) {
      return { ok: false, error: "Очередь анонсов заполнена. Попробуйте позже." };
    }
    // These blocks are appended verbatim by finalization. Hiding them from the
    // model prevents a paraphrased copy followed by the same mandatory text.
    const generationBrief = stripSheetNoteFromBrief(brief).replace(/\*([^*]+)\*/g, " ").trim();
    if (!generationBrief) return { ok: false, error: "Укажите тему встречи помимо обязательного текста подписи." };
    const job = { version: 1, id, kind: "generation", createdAt: Date.now(), brief: generationBrief, systemPrompt, revisionRemarks: options.revisionRemarks };
    const temporary = path.join(queue, `.${id}.tmp`);
    await fs.writeFile(temporary, JSON.stringify(job), { flag: "wx", mode: 0o660 });
    await fs.rename(temporary, path.join(queue, `${id}.json`));
    queued = true;
    const resultFile = path.join(root, "results", `${id}.json`);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (options.signal?.aborted) return { ok: false, error: "Генерация анонса отменена." };
      let result;
      try {
        const stat = await fs.stat(resultFile);
        if (stat.size > 100_000) throw new Error("Oversized worker result");
        result = JSON.parse(await fs.readFile(resultFile, "utf8"));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      if (result) {
        if (result.id !== id || result.version !== 1) throw new Error("Mismatched worker result");
        settled = true;
        if (result.ok !== true) {
          // Worker emits fixed public error codes, never raw CLI diagnostics.
          const errors: Record<string, string> = {
            auth_required: "Нужно войти в ChatGPT для генератора на сервере.",
            image_tool_unavailable: "Встроенная генерация фото недоступна в Codex worker. Платный API не использовался.",
            generation_timeout: "Генерация фото заняла слишком много времени. Попробуйте ещё раз.",
            copywriter_unavailable: "Сценарист не смог подготовить текст анонса. Изображение не создавалось; попробуйте позже.",
            copywriter_timeout: "Подготовка текста заняла слишком много времени. Изображение не создавалось; попробуйте позже.",
            worker_restarted: "Генератор был перезапущен во время задания. Создайте анонс заново; старое задание автоматически не повторялось.",
          };
          return { ok: false, error: errors[String(result.error)] ?? "Генератор не создал готовый анонс. Платный API не использовался; диагностика сохранена на сервере." };
        }
        if (result.builtInImageGeneration !== true || result.photoFile !== `${id}.photo.png`) {
          throw new Error("Missing image-generation provenance");
        }
        const data = parseAnnounceJson(JSON.stringify(result.fields));
        if (!data || !data.post_text.trim()) throw new Error("Invalid announcement fields");
        const photoPath = path.join(root, "results", result.photoFile);
        const stat = await fs.lstat(photoPath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1000 || stat.size > MAX_PHOTO_BYTES) {
          throw new Error("Invalid generated raster size");
        }
        const photo = await fs.readFile(photoPath);
        const metadata = await sharp(photo, { limitInputPixels: 40_000_000 }).metadata();
        if (!["png", "jpeg", "webp"].includes(metadata.format ?? "") ||
            (metadata.width ?? 0) < 512 || (metadata.height ?? 0) < 512) {
          throw new Error("Invalid generated raster format");
        }
        if (options.signal?.aborted) return { ok: false, error: "Генерация анонса отменена." };
        return { ok: true, data: finalizeAnnounceFields(data, brief, { exactTopicTitle: true }), photo, jobId: id, layoutId: result.creative?.layoutId };
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    return { ok: false, error: "Не дождался фото от генератора по подписке. Попробуйте позже." };
  } catch {
    return { ok: false, error: "Генератор фото по подписке недоступен или вернул некорректный результат. Старый фон и платный API не подставлялись." };
  } finally {
    if (queued && !settled) {
      // Do not leave a timed-out queued job to consume subscription limits later.
      await fs.writeFile(path.join(root, "queue", `${id}.cancel`), "cancelled", { mode: 0o660 }).catch(() => {});
    }
    inflightByAdmin.delete(adminUserId);
  }
}
