import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { SUBSCRIPTION_QUEUE_ROOT, type SubscriptionPhotoOptions } from "./subscriptionPhoto.js";
import type { AnnounceLlmJson } from "./types.js";
import type { PosterLogoMetadata } from "./posterLogo.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type DirectorReview = { verdict: "approve" | "remarks"; remarks: string[] };

/** A distinct model stage reviews the actual final branded bitmap, never a mock. */
export async function reviewSubscriptionAnnouncePoster(
  sourceJobId: string,
  poster: Buffer,
  fields: AnnounceLlmJson,
  logo: PosterLogoMetadata,
  options: SubscriptionPhotoOptions = {},
): Promise<{ ok: true; review: DirectorReview; reviewId: string } | { ok: false; error: string }> {
  if (options.signal?.aborted) return { ok: false, error: "Проверка афиши отменена." };
  if (!UUID.test(sourceJobId)) return { ok: false, error: "Некорректное исходное задание афиши." };
  const configured = options.queueRoot ?? (process.env.VERNATUN_ANNOUNCE_QUEUE_DIR?.trim() || SUBSCRIPTION_QUEUE_ROOT);
  if (!path.isAbsolute(configured)) return { ok: false, error: "Некорректный каталог Арт-директора." };
  const root = path.resolve(configured);
  const id = randomUUID();
  let queued = false;
  let settled = false;
  try {
    const status = JSON.parse(await fs.readFile(path.join(root, "worker-status.json"), "utf8"));
    if (status.version !== 1 || status.ready !== true || !Number.isFinite(status.updatedAt) ||
        Date.now() - status.updatedAt > 45_000 || status.updatedAt > Date.now() + 5000) {
      return { ok: false, error: "Арт-директор сейчас недоступен. Афиша не допущена к публикации." };
    }
    const queue = path.join(root, "queue");
    if ((await fs.readdir(queue)).filter(x => x.endsWith(".json")).length >= 10) {
      return { ok: false, error: "Очередь Арт-директора заполнена. Афиша не допущена к публикации." };
    }
    const metadata = await sharp(poster, { limitInputPixels: 40_000_000 }).metadata();
    if (metadata.format !== "png" || metadata.width !== 1080 || metadata.height !== 1350 || poster.length > 20 * 1024 * 1024) {
      throw new Error("Invalid branded poster");
    }
    const photoFile = `${id}.review.png`;
    const photoTemporary = path.join(root, "results", `.${id}.review.tmp`);
    await fs.writeFile(photoTemporary, poster, { flag: "wx", mode: 0o660 });
    await fs.rename(photoTemporary, path.join(root, "results", photoFile));
    const job = { version: 1, id, kind: "art-director-review", createdAt: Date.now(), sourceJobId, photoFile, fields, logo, revisionRemarks: options.revisionRemarks };
    const temporary = path.join(queue, `.${id}.tmp`);
    await fs.writeFile(temporary, JSON.stringify(job), { flag: "wx", mode: 0o660 });
    await fs.rename(temporary, path.join(queue, `${id}.json`));
    queued = true;
    const deadline = Date.now() + (options.timeoutMs ?? 4 * 60_000);
    while (Date.now() < deadline) {
      if (options.signal?.aborted) return { ok: false, error: "Проверка афиши отменена." };
      let result;
      try {
        const file = path.join(root, "results", `${id}.json`);
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 100_000) throw new Error("Invalid review result");
        result = JSON.parse(await fs.readFile(file, "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (result) {
        if (result.version !== 1 || result.id !== id) throw new Error("Mismatched review");
        settled = true;
        if (result.ok !== true) return { ok: false, error: "Арт-директор не смог проверить афишу. Публикация закрыта; новое изображение автоматически не создавалось." };
        if (result.sourceJobId !== sourceJobId || !["approve", "remarks"].includes(result.review?.verdict) ||
            !Array.isArray(result.review?.remarks) || result.review.remarks.length > 12 ||
            result.review.remarks.some((remark: unknown) => typeof remark !== "string" || !remark.trim() || remark.length > 1200)) {
          throw new Error("Invalid Art Director verdict");
        }
        if ((result.review.verdict === "approve" && result.review.remarks.length !== 0) ||
            (result.review.verdict === "remarks" && result.review.remarks.length === 0)) throw new Error("Contradictory Art Director verdict");
        return { ok: true, review: result.review as DirectorReview, reviewId: id };
      }
      await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 1500));
    }
    return { ok: false, error: "Арт-директор не завершил проверку вовремя. Афиша не допущена к публикации." };
  } catch {
    return { ok: false, error: "Не удалось подтвердить проверку Арт-директора. Публикация закрыта; автоматической перерисовки нет." };
  } finally {
    if (queued && !settled) await fs.writeFile(path.join(root, "queue", `${id}.cancel`), "cancelled", { mode: 0o660 }).catch(() => {});
  }
}
