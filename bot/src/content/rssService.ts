import { createHash } from "node:crypto";
import Parser from "rss-parser";
import type { PrismaClient } from "@prisma/client";

/** Результат parseURL rss-parser. */
type RssParsedFeed = Parser.Output<Record<string, unknown>>;

const PARSER_HEADERS = {
  "User-Agent": "VernatunClubBot/1.0 (+https://t.me)",
};

const parser = new Parser({
  timeout: 20000,
  headers: PARSER_HEADERS,
});

const DISCOVERY_FETCH_MS = 15000;
const MAX_DISCOVERY_PARSE_ATTEMPTS = 14;

const DISCOVERY_FETCH_HEADERS = {
  ...PARSER_HEADERS,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

function resolveHrefAgainstPage(pageUrl: string, href: string): string | null {
  try {
    return new URL(href.trim(), pageUrl).href;
  } catch {
    return null;
  }
}

/**
 * Ссылки на RSS/Atom из &lt;link rel="alternate" type="...rss...|...atom..." href="..."&gt;.
 */
export function extractAlternateFeedUrls(html: string, pageUrl: string): string[] {
  const out: string[] = [];
  const re = /<link\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const tag = m[0];
    if (!/rel\s*=\s*["'][^"']*alternate[^"']*["']/i.test(tag)) continue;
    if (!/type\s*=\s*["'][^"']*(?:rss\+xml|atom\+xml)[^"']*["']/i.test(tag)) continue;
    const hrefM = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!hrefM) continue;
    const abs = resolveHrefAgainstPage(pageUrl, hrefM[1]);
    if (abs) out.push(abs);
  }
  return out;
}

/** Типичные пути лент от корня сайта (если вместо RSS вставили главную страницу). */
export function guessCommonFeedUrls(pageUrl: string): string[] {
  try {
    const u = new URL(pageUrl);
    const o = u.origin;
    const paths = [
      "/feed",
      "/feed/",
      "/rss",
      "/rss/",
      "/feed.xml",
      "/rss.xml",
      "/atom.xml",
      "/feeds/posts/default",
    ];
    return paths.map((p) => o + p);
  } catch {
    return [];
  }
}

function feedHasItemWithLinkOrGuid(feed: RssParsedFeed): boolean {
  return (feed.items ?? []).some((it) =>
    Boolean((it.link ?? "").trim() || (it.guid ?? "").trim()),
  );
}

async function fetchHtmlForFeedDiscovery(url: string): Promise<string | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), DISCOVERY_FETCH_MS);
  try {
    const res = await fetch(url, {
      headers: DISCOVERY_FETCH_HEADERS,
      signal: ac.signal,
      redirect: "follow",
    });
    const text = await res.text();
    if (!res.ok) return null;
    const head = text.trimStart().slice(0, 200);
    if (head.startsWith("<?xml") || head.startsWith("<rss") || head.startsWith("<feed")) {
      return null;
    }
    if (text.length > 2_000_000) return null;
    return text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function tryParseFeedUrl(p: Parser, url: string): Promise<RssParsedFeed | null> {
  try {
    return await p.parseURL(url);
  } catch {
    return null;
  }
}

/**
 * Загружает RSS/Atom: сначала сам URL, при неудаче или пустых элементах — link rel=alternate и типичные /feed, /rss.
 */
export async function loadFeedWithDiscovery(
  p: Parser,
  seedUrl: string,
): Promise<{ feed: RssParsedFeed; resolvedFeedUrl: string } | null> {
  const seed = seedUrl.trim();
  const feed = await tryParseFeedUrl(p, seed);
  if (feed && feedHasItemWithLinkOrGuid(feed)) {
    return { feed, resolvedFeedUrl: seed };
  }

  const html = await fetchHtmlForFeedDiscovery(seed);
  const candidates: string[] = [];
  if (html) {
    candidates.push(...extractAlternateFeedUrls(html, seed));
  }
  candidates.push(...guessCommonFeedUrls(seed));

  const seen = new Set<string>();
  const normSeed = normalizeRssFeedUrl(seed);
  if (normSeed) seen.add(normSeed);

  let attempts = 0;
  for (const c of candidates) {
    const n = normalizeRssFeedUrl(c);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    if (attempts++ >= MAX_DISCOVERY_PARSE_ATTEMPTS) break;
    const f = await tryParseFeedUrl(p, n);
    if (f && feedHasItemWithLinkOrGuid(f)) {
      return { feed: f, resolvedFeedUrl: n };
    }
  }

  return null;
}

/** Максимум символов полного текста статьи после снятия HTML (в промпт для ИИ). */
const MAX_ARTICLE_PLAIN = 12_000;
/** Верхняя граница всего черновика (метаданные + текст), символов. */
const MAX_DRAFT_BODY = 14_000;

export type RssItemDraft = {
  dedupeKey: string;
  feedUrl: string;
  title: string;
  link: string;
  body: string;
};

/**
 * Парсинг `rssFeedsJson` из ContentConfig: ожидается JSON-массив строк URL.
 */
export function parseRssFeedUrls(json: unknown): string[] {
  if (!Array.isArray(json)) return [];
  return json.filter((x): x is string => typeof x === "string" && x.trim().length > 4);
}

/** Нормализованный URL для сравнения дубликатов (как в браузере). */
export function normalizeRssFeedUrl(input: string): string | null {
  try {
    return new URL(input.trim()).href;
  } catch {
    return null;
  }
}

/**
 * Все http(s)-ссылки из текста: несколько строк, пробелы, запятые в одном сообщении.
 */
export function extractHttpUrlsFromText(text: string): string[] {
  const re = /https?:\/\/[^\s<>'"{}|\\^`\]]+/gi;
  const chunks = text.match(re) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (let chunk of chunks) {
    chunk = chunk.replace(/[.,;:!?)'\]]+$/g, "");
    const key = normalizeRssFeedUrl(chunk);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export function makeDedupeKey(feedUrl: string, guid?: string | null, link?: string | null): string {
  const g = (guid ?? "").trim();
  const l = (link ?? "").trim();
  const raw = `${feedUrl}|${g}|${l}`;
  return createHash("sha256").update(raw).digest("hex");
}

/**
 * HTML из RSS → плоский текст для передачи в LLM (без тегов).
 */
export function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCharCode(code) : _;
    })
    .replace(/\s+\n/g, "\n")
    .replace(/\n\s+/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Собирает развёрнутый черновик для нейросети: метаданные ленты + явные ссылки + длинный текст.
 */
export function buildRssItemBodyForLlm(
  feedUrl: string,
  feedChannelTitle: string | undefined,
  it: Parser.Item,
): string {
  const link = (it.link ?? "").trim();
  const guid = (it.guid ?? "").trim();
  const title = (it.title ?? "").trim() || "Без заголовка";
  const materialUrl =
    link ||
    (guid.startsWith("http://") || guid.startsWith("https://") ? guid : "");
  const dateLine = [it.isoDate, it.pubDate].filter(Boolean).join(" / ") || "—";
  const author = (it.creator ?? "").trim() || "—";
  const categories =
    Array.isArray(it.categories) && it.categories.length > 0
      ? it.categories.map((c) => String(c).trim()).filter(Boolean).join(", ")
      : "—";
  let enclosureLine = "—";
  if (it.enclosure?.url) {
    enclosureLine = it.enclosure.url + (it.enclosure.type ? ` (${it.enclosure.type})` : "");
  }

  const rawContent = (it.content ?? "").trim();
  const snippet = (it.contentSnippet ?? "").trim();
  const fromHtml = rawContent ? stripHtmlToPlainText(rawContent) : "";
  let articlePlain = fromHtml.length >= snippet.length ? fromHtml : snippet;
  if (!articlePlain && snippet) articlePlain = snippet;
  if (!articlePlain && fromHtml) articlePlain = fromHtml;

  let truncatedNote = "";
  if (articlePlain.length > MAX_ARTICLE_PLAIN) {
    articlePlain = articlePlain.slice(0, MAX_ARTICLE_PLAIN).trimEnd() + "…";
    truncatedNote = "\n(Текст статьи в черновике обрезан по длине; ссылка на материал выше — полная.)";
  }

  const channelTitle = (feedChannelTitle ?? "").trim() || "—";

  const meta = [
    "=== ДАННЫЕ ИЗ RSS (сохрани ссылку на материал в посте полным URL) ===",
    `URL ленты (RSS): ${feedUrl}`,
    `Название канала/издания: ${channelTitle}`,
    `Заголовок материала: ${title}`,
    `ПЕРВОИСТОЧНИК (ссылка на страницу материала): ${materialUrl || "—"}`,
    guid && guid !== materialUrl ? `GUID: ${guid}` : null,
    `Дата публикации (как в ленте): ${dateLine}`,
    `Автор (если указан): ${author}`,
    `Рубрики/теги: ${categories}`,
    `Вложения / медиа (если есть): ${enclosureLine}`,
  ]
    .filter(Boolean)
    .join("\n");

  const body =
    `${meta}\n\n=== ПОЛНЫЙ ТЕКСТ / ОПИСАНИЕ ИЗ ЛЕНТЫ ===\n` +
    (articlePlain || "(В ленте нет текста кроме заголовка — опирайся на заголовок и ссылку.)") +
    truncatedNote;

  if (body.length <= MAX_DRAFT_BODY) return body;
  return body.slice(0, MAX_DRAFT_BODY).trimEnd() + "…\n\n[Черновик усечён по общему лимиту; URL материала — в блоке «ПЕРВОИСТОЧНИК».]";
}

export type PickNextRssItemOptions = {
  /**
   * Только для `/content_demo`: не отсекать материалы, уже есть в `posted_feed_items`.
   * Автопост и дедуп при реальной публикации в чат остаются; модератор решает, выкладывать или нет.
   */
  ignorePostedHistory?: boolean;
  /**
   * Только для `/content_demo`: пропускать материалы из `content_demo_seen_items`
   * (уже показывали в демо, в том числе после /post_discard).
   */
  skipContentDemoSeen?: boolean;
};

/**
 * Берёт первый подходящий элемент из лент (по порядку лент и элементов в ленте).
 * По умолчанию пропускает то, что уже в `posted_feed_items`, и то, что в `rss_draft_holds`.
 *
 * Публичные Telegram-каналы обычным ботом по Bot API не «читаются» как лента;
 * для этого нужны RSS зеркала, MTProto-клиент или официальные ограниченные API — вне этого модуля.
 */
export async function pickNextUnpostedItem(
  prisma: PrismaClient,
  feedUrls: string[],
  options?: PickNextRssItemOptions,
): Promise<RssItemDraft | null> {
  const excludePostedFromDb = !options?.ignorePostedHistory;
  const skipContentDemoSeen = Boolean(options?.skipContentDemoSeen);
  for (const feedUrl of feedUrls) {
    const loaded = await loadFeedWithDiscovery(parser, feedUrl.trim());
    if (!loaded) {
      console.error(
        `[rss] Не удалось открыть ленту (URL не RSS или сайт недоступен; пробовали rel=alternate и типичные /feed, /rss): ${feedUrl}`,
      );
      continue;
    }

    const { feed, resolvedFeedUrl } = loaded;
    const feedChannelTitle = feed.title;
    const items = feed.items ?? [];
    for (const it of items) {
      const link = it.link?.trim() || "";
      const guid = it.guid?.trim() || "";
      if (!link && !guid) {
        continue;
      }
      const dedupeKey = makeDedupeKey(resolvedFeedUrl, guid || null, link || null);
      if (excludePostedFromDb) {
        const exists = await prisma.postedFeedItem.findUnique({ where: { dedupeKey } });
        if (exists) {
          continue;
        }
      }
      const held = await prisma.rssDraftHold.findUnique({ where: { dedupeKey } });
      if (held) {
        continue;
      }
      const smmSkip = await prisma.rssSmmFilterSkip.findUnique({ where: { dedupeKey } });
      if (smmSkip) {
        continue;
      }
      if (skipContentDemoSeen) {
        const demoSeen = await prisma.contentDemoSeenItem.findUnique({ where: { dedupeKey } });
        if (demoSeen) {
          continue;
        }
      }
      const title = it.title?.trim() || "Без заголовка";
      const body = buildRssItemBodyForLlm(resolvedFeedUrl, feedChannelTitle, it);
      return { dedupeKey, feedUrl: resolvedFeedUrl, title, link: link || guid, body };
    }
  }
  return null;
}
