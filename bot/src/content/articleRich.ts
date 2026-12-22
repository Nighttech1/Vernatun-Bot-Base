import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { Input, type Telegram } from "telegraf";
import sharp from "sharp";

type ImageBlock = { type: "image"; url: string; file?: string; sha256?: string; alt: string; rights: string; caption?:string; origin?:{source?:string; synthetic?:boolean; generator?:string; digest?:string; kind?:string} };
type ArticleBlock = { type: "p" | "h2" | "h3"; text: string } | ImageBlock;
export type ArticleDraft = {
  id: string; revision: number; status: string; reviewedByEditor: boolean;
  ownerChoice?:boolean; notesHash?:string; editorAccepted?:boolean;
  format?:string; languageChecked?:boolean; slug: string; tag: string; title: string; description: string;
  blocks: ArticleBlock[]; sources: {title: string; url: string}[];
};
export type Version = { article: ArticleDraft; dir: string; hash: string };
export const WORDS_PER_MINUTE = 180;
export const MAX_WORDS = WORDS_PER_MINUTE * 4;

// Keep in sync with desk.word_count, including the public question block and captions.
export function articleWords(a:ArticleDraft) {
  const parts=[a.title,"Источники"];
  const first=a.blocks[0];
  if (first?.type!=="p" || first.text!==a.description) parts.push(a.description);
  for (const source of a.sources) parts.push(source.title);
  for (const b of a.blocks) {
    if (b.type==="image") parts.push(...(b.caption!==undefined ? [b.caption.trim()||b.alt.trim()] : [b.alt,b.rights]));
    else parts.push(b.text);
  }
  return parts.join(" ").match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
}

export const articleId = /^V-\d{6}-ART-\d{1,12}$/;
export const digest = (raw: Buffer) => createHash("sha256").update(raw).digest("hex");
const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function https(raw: string) {
  const u = new URL(raw);
  if (u.protocol !== "https:" || u.username || u.password || u.port || raw.length > 2000) throw Error("Unsafe link");
  return esc(u.href);
}

export async function loadVersion(root: string, id: string): Promise<Version> {
  if (!articleId.test(id)) throw Error("Invalid article ID");
  const dir = path.join(root, id), filename = path.join(dir, "article.json");
  const file = await lstat(filename);
  if (!file.isFile() || file.size > 300_000 || !(await lstat(dir)).isDirectory()) throw Error("Invalid draft");
  const raw = await readFile(filename);
  const article: ArticleDraft = JSON.parse(raw.toString("utf8"));
  if (article.id !== id || !Number.isSafeInteger(article.revision) || article.revision < 1 ||
      !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(article.slug) || !article.title.trim() || !article.tag.trim() ||
      !Array.isArray(article.blocks) || article.blocks.length > 400 || !Array.isArray(article.sources) || article.sources.length > 30)
    throw Error("Invalid article fields");
  return { article, dir, hash: digest(raw) };
}

export async function renderArticle({article: a, dir}: Version) {
  const count=articleWords(a);
  if (count>MAX_WORDS) throw Error("Article exceeds four minutes");
  const lines = [`<h1>${esc(a.title)}</h1>`];
  if (a.description && a.blocks[0]?.type === "p" && a.blocks[0].text !== a.description)
    lines.push(`<p><i>${esc(a.description)}</i></p>`);
  const media: { id:string; media: {type:"photo";media:string} }[] = [];
  const photoSources = new Set<string>();
  const attachments: Record<string, ReturnType<typeof Input.fromBuffer>> = {};
  let images = 0, afterParagraph = false, hasInterior = false, seenParagraph = false, bytes = 0;
  for (const block of a.blocks) {
    if (block.type === "image") {
      if (++images > 50 || !block.alt.trim() || !block.rights.trim()) throw Error("Invalid photo");
      if (seenParagraph) afterParagraph = true;
      let url: string;
      const file = block.file ?? (block.url?.startsWith("media/") ? block.url : undefined);
      if (file) {
        if (!/^media\/[A-Za-z0-9_-]{1,120}\.(?:jpg|jpeg|webp|png)$/i.test(file)) throw Error("Invalid media name");
        const location = path.join(dir, file);
        const item = await lstat(location);
        if (!(await lstat(path.join(dir, "media"))).isDirectory() || !item.isFile() || item.size > 10_000_000 ||
            (bytes += item.size) > 46_000_000) throw Error("Invalid local media");
        const data = await readFile(location);
        if (digest(data) !== block.sha256) throw Error("Media changed since editor review");
        // Telegram treats WebP as stickers in some paths. Normalize images for reliable photo uploads.
        const jpeg = await sharp(data, {limitInputPixels: 40_000_000}).rotate().resize({ width: 2200, height: 2200, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
        const id = "pic" + images;
        attachments[id] = Input.fromBuffer(jpeg, id + ".jpg");
        media.push({id, media:{type:"photo", media:"attach://" + id}});
        url = "tg://photo?id=" + id;
      } else url = https(block.url);
      if (block.caption!==undefined) {
        const origin = block.origin;
        if (origin?.synthetic === true) {
          if (!file?.endsWith(".png") || origin.kind!=="illustration" || origin.generator!=="image_generation" ||
              origin.digest!==block.sha256 || origin.source || !block.caption.trim() || block.rights!==block.caption)
            throw Error("Invalid illustration provenance");
        } else {
          if (!origin?.source) throw Error("Missing image provenance");
          photoSources.add(https(origin.source).split("#")[0]!);
        }
        const label=block.caption.trim()||block.alt.trim();
        if (!label) throw Error("Missing image caption");
        const credit=`<figcaption>${esc(label)}</figcaption>`;
        lines.push(`<figure><img src="${url}"/>${credit}</figure>`);
      } else {
        lines.push(`<figure><img src="${url}"/><figcaption>${esc(block.alt)}<cite>${esc(block.rights)}</cite></figcaption></figure>`);
      }
    } else if (["p","h2","h3"].includes(block.type) && block.text.trim()) {
      if (block.type === "p") {
        seenParagraph = true;
        if (afterParagraph) hasInterior = true;
      }
      lines.push(`<${block.type}>${esc(block.text)}</${block.type}>`);
    } else throw Error("Invalid text block");
  }
  if (!hasInterior && !(a.ownerChoice===true && images===0)) throw Error("An image between paragraphs is required");
  // Old drafts may mix media URLs into the bibliography. Never emit those
  // links, even when the article is reopened or forwarded to the channel.
  const sources = a.sources.filter(({url}) => {
    const u = new URL(url);
    let file: string;
    try { file = decodeURIComponent(u.pathname).replace(/\/+$/, ""); }
    catch { return false; }
    return !photoSources.has(https(url).split("#")[0]!) &&
      !["upload.wikimedia.org","images.metmuseum.org","live.staticflickr.com","openverse.org"].includes(u.hostname) &&
      !/(?:\.(?:jpe?g|png|gif|webp|tiff?|avif|svg)|\/(?:File|Файл|Պատկեր):[^/]*)$/iu.test(file) &&
      !(u.hostname==="commons.wikimedia.org" && /file:/i.test(u.searchParams.get("title") ?? ""));
  });
  if (sources.length) {
    const ending=lines.at(-21)==="<h2>5 слов к встрече</h2>" ? lines.splice(-21) : lines.at(-8)==="<h2>7 вопросов для обсуждения</h2>" ? lines.splice(-8) : [];
    lines.push("<hr/><h3>Источники</h3>");
    for (const src of sources) lines.push(`<p><a href="${https(src.url)}">${esc(src.title)}</a></p>`);
    lines.push(...ending);
  }
  const html = lines.join("\n");
  if (html.length > 32768) throw Error("Article exceeds Telegram limits");
  return { html, media, attachments, minutes:Math.ceil(count/WORDS_PER_MINUTE) };
}

// Telegraf 4 does not yet type sendRichMessage. Its raw callApi still handles multipart,
// proxy and cancellation. In multipart mode rich_message must be serialized explicitly.
export async function sendArticle(telegram: Telegram, recipient: string | number, content: Awaited<ReturnType<typeof renderArticle>>, preview?: {revision:number; key:string; notes?:string[]}) {
  const {html, media, attachments} = content;
  const prefix = preview ? `<p><b>Статья подготовлена на согласование · версия ${preview.revision} · чтение до ${content.minutes} мин</b></p>\n` : "";
  let suffix="";
  if (preview?.notes) {
    suffix="<hr/><h3>Замечания редактора</h3>";
    for(const line of preview.notes) {
      const paragraph="<p>"+esc(line)+"</p>";
      if(prefix.length+html.length+suffix.length+paragraph.length>32450) {
        suffix+="<p>Список сокращён. «Продолжить» учтёт все замечания.</p>";
        break;
      }
      suffix+=paragraph;
    }
    suffix+="<p>«Продолжить» — исправить замечания редактора. «Замечания» — внести только твои правки. «Апрув» — опубликовать показанную версию.</p>";
  }
  if (prefix.length + html.length + suffix.length > 32768) throw Error("Preview exceeds Telegram limits");
  const rich = { html: prefix + html + suffix, ...(media.length ? { media } : {}) };
  const payload = {
    chat_id: recipient, rich_message: media.length ? JSON.stringify(rich) : rich, ...attachments,
    ...(preview ? {reply_markup: {inline_keyboard:[preview.notes ? [
      {text:"Продолжить",callback_data:"art:go:"+preview.key},
      {text:"Замечания",callback_data:"art:rev:"+preview.key},
      {text:"Апрув",callback_data:"art:ok:"+preview.key},
    ] : [
      {text:"Аппрув",callback_data:"art:ok:"+preview.key},
      {text:"Замечания",callback_data:"art:rev:"+preview.key},
      {text:"Иллюстрации",callback_data:"art:img:"+preview.key},
    ]]}} : {}),
  };
  const api = telegram as unknown as {callApi(method: "sendRichMessage", args: typeof payload, options: {signal: AbortSignal}): Promise<{message_id:number}>};
  const sent = await api.callApi("sendRichMessage", payload, {signal:AbortSignal.timeout(90_000)});
  if (!Number.isSafeInteger(sent.message_id) || sent.message_id <= 0) throw Error("Unconfirmed send");
  return sent.message_id;
}
