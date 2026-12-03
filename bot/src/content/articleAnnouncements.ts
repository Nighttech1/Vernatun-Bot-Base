import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { Telegram } from "telegraf";

const base = "https://vernatunspeakclub.com/articles/";
const interval = 15 * 60_000;

type Article = { telegram: boolean; slug: string; url: string; pageSha256: string; title: string; teaser: string };

function validArticle(value: unknown): value is Article {
  if (!value || typeof value !== "object") return false;
  const a = value as Partial<Article>;
  return a.telegram === true && typeof a.slug === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a.slug) &&
    a.url === base + a.slug && typeof a.pageSha256 === "string" && /^[\da-f]{64}$/.test(a.pageSha256) &&
    typeof a.title === "string" && a.title.length > 0 && a.title.length <= 200 &&
    typeof a.teaser === "string" && a.teaser.length <= 1000;
}

async function readSite(url: string) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return Buffer.from(await response.arrayBuffer());
}

export async function announce(prisma: PrismaClient, telegram: Telegram, channel: string, article: Article, load = readSite) {
  const receipts = prisma.articleAnnouncement;
  const { url, pageSha256: sha } = article;
  const where = { channel_url: { channel, url } };
  const prior = await receipts.findUnique({ where });
  // Edits can safely retry after a crash. Never automatically repeat an ambiguous first send.
  const staleEdit = prior?.state === "editing" && prior.updatedAt.getTime() < Date.now() - interval;
  if (prior && !staleEdit && (prior.state !== "sent" || prior.sha === sha)) return;
  const bytes = await load(url);
  if (createHash("sha256").update(bytes).digest("hex") !== sha) return;

  if (!prior) {
    try {
      await receipts.create({ data: { channel, url, sha, state: "sending" } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return;
      throw err;
    }
  } else {
    // Changing a published article updates the original channel message.
    const claim = await receipts.updateMany({ where: { channel, url, sha: prior.sha, state: prior.state, updatedAt: prior.updatedAt }, data: { state: "editing" } });
    if (!claim.count) return;
  }

  const text = ["Всем привет! На сайте Вернатуна вышла статья «" + article.title + "».",
    article.teaser, "Приятного чтения! " + url].filter(Boolean).join("\n\n");
  try {
    const id = prior?.messageId;
    let messageId: number;
    if (id) {
      await telegram.editMessageText(channel, id, undefined, text);
      messageId = id;
    } else {
      messageId = (await telegram.sendMessage(channel, text)).message_id;
    }
    await receipts.update({ where, data: { sha, state: "sent", messageId } });
  } catch (err) {
    const tg = (err as {response?: {error_code?: number; description?: string}} | null)?.response;
    if (prior?.messageId && tg?.error_code === 400 && tg.description?.includes("message is not modified")) {
      await receipts.update({ where, data: { sha, state: "sent" } });
      return;
    }
    // A rejected Telegram request can be retried. A timeout after send may have posted.
    if (prior) await receipts.update({ where, data: { state: "sent" } });
    else if (tg?.error_code && tg.error_code >= 400 && tg.error_code < 500)
      await receipts.delete({ where });
    else await receipts.update({ where, data: { state: "uncertain" } });
    throw err;
  }
}

export function startArticleAnnouncements(prisma: PrismaClient, telegram: Telegram, channel: string) {
  let running = false;
  async function poll() {
    if (running) return;
    running = true;
    try {
      const body = JSON.parse((await readSite(base + "releases.json")).toString("utf8"));
      if (body?.version !== 1 || !Array.isArray(body.articles)) throw new Error("Invalid article index");
      for (const article of body.articles.slice().reverse()) {
        if (!validArticle(article)) continue;
        try { await announce(prisma, telegram, channel, article); }
        catch { console.error("[articles] Failed announcement", article.slug); }
      }
    } catch { console.error("[articles] Website publication queue unavailable"); }
    finally { running = false; }
  }
  void poll();
  return setInterval(() => void poll(), interval);
}
