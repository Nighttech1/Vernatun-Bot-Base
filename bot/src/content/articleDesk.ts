import { randomUUID } from "node:crypto";
import { readdir, link, unlink, writeFile, chmod, readFile } from "node:fs/promises";
import path from "node:path";
import type { Context, Telegraf } from "telegraf";
import { resolveBotCreatorTelegramUserId } from "../admin/cartelAuth.js";
import type { EnvShape } from "../env.js";
import type { AiEnvKeys } from "../llm/keys.js";
import { transcribeScheduleVoice } from "../modules/schedule/voice.js";
import { articleId, loadVersion, renderArticle, sendArticle, type Version } from "./articleRich.js";

type Options = {root?:string; channel?:string; transcribe?:typeof transcribeScheduleVoice};
type RecordFile = Record<string, unknown>;
function named(v:Version, kind:string) { return path.join(v.dir, kind+"-"+v.article.revision+".json"); }
function isReview(v:Version) { return v.article.status === "review" && v.article.reviewedByEditor === true; }
function ref(v:Version) { return v.article.id+":"+v.hash.slice(0,24); }
function stamp(v:Version) { return {id:v.article.id, revision:v.article.revision, hash:v.hash, at:new Date().toISOString()}; }

async function read(file:string): Promise<RecordFile | undefined> {
  try { return JSON.parse(await readFile(file,"utf8")); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}

// A hard link publishes the complete record exactly once, even on concurrent callbacks.
async function once(file:string, record:RecordFile): Promise<boolean> {
  const tmp = file+"."+randomUUID()+".tmp";
  try {
    await writeFile(tmp,JSON.stringify(record)+"\n",{mode:0o640,flag:"wx"});
    await chmod(tmp,0o640);
    await link(tmp,file);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  } finally { await unlink(tmp).catch(()=>{}); }
}

export function registerArticleDesk(bot:Telegraf, env:EnvShape, keys:AiEnvKeys, options:Options={}) {
  const owner = resolveBotCreatorTelegramUserId(env);
  const root = options.root ?? "/var/lib/vernatun-articles";
  const channel = (options.channel ?? process.env.VERNATUN_ARTICLE_CHANNEL)?.trim();
  const telegram = bot.telegram;
  const privateOwner = (ctx:Context) => !!owner && ctx.chat?.type==="private" && ctx.chat.id===owner && ctx.from?.id===owner && !ctx.from.is_bot;
  const load = (id:string) => loadVersion(root,id);
  const current = async (v:Version) => (await load(v.article.id)).hash===v.hash;
  const busy = new Set<string>();
  async function preview(v:Version, explicit=false) {
    if (!owner || !isReview(v) || busy.has(v.hash) || await read(named(v,"decision"))) return;
    const receipt = named(v,"preview");
    if (!explicit && await read(receipt)) return;
    if (busy.has(v.hash)) return;
    busy.add(v.hash);
    try {
      const content = await renderArticle(v);
      if (!await current(v) || await read(named(v,"decision"))) return;
      const messageId = await sendArticle(telegram,owner,content,{key:ref(v),revision:v.article.revision});
      await once(receipt,{...stamp(v),messageId});
    } finally { busy.delete(v.hash); }
  }
  async function publish(v:Version, d:RecordFile) {
    if (!owner || channel !== "@mosarmclub" || !isReview(v) || d.hash!==v.hash || d.action!=="approve" ||
        d.id!==v.article.id || d.revision!==v.article.revision || await read(named(v,"telegram"))) return;
    const site = await read(named(v,"site"));
    const expected = "https://vernatunspeakclub.com/articles/"+v.article.slug;
    if (site?.hash!==v.hash || (site.url!==expected && site.url!==expected+"/")) return;
    const lock = named(v,"telegram-sending");
    if (await read(lock)) return;
    const content = await renderArticle(v);
    if (!await current(v) || !await once(lock,stamp(v))) return;
    try {
      const messageId = await sendArticle(telegram,channel,content);
      const url = "https://t.me/"+channel.slice(1)+"/"+messageId;
      await once(named(v,"telegram"),{...stamp(v),url,messageId});
      await telegram.sendMessage(owner,`Статья «${v.article.title}» опубликована.\n${url}\n${site.url}`).catch(()=>{});
    } catch (e) {
      const code = (e as {response?:{error_code?:number}}).response?.error_code;
      // Retry only a definite rate-limit rejection. Unknown outcomes could be live posts.
      if (code===429) { await unlink(lock); return; }
      await once(named(v,"telegram-error"),{...stamp(v),code:code ?? "uncertain"});
      await telegram.sendMessage(owner,`Публикация «${v.article.title}» в Telegram не подтверждена. Проверьте канал перед повторной отправкой. Сайт уже обновлён.`).catch(()=>{});
    }
  }
  let active = false;
  const retryAfter = new Map<string,number>();
  async function poll() {
    if (active || !owner) return;
    active=true;
    try {
      const entries = await readdir(root,{withFileTypes:true});
      let pushed=false;
      for (const entry of entries) {
        if (!entry.isDirectory() || !articleId.test(entry.name) || (retryAfter.get(entry.name) ?? 0)>Date.now()) continue;
        try {
          const v=await load(entry.name);
          if (!isReview(v)) continue;
          const d=await read(named(v,"decision"));
          if (d) await publish(v,d);
          else if (!pushed && !await read(named(v,"preview"))) { pushed=true; await preview(v); }
          retryAfter.delete(entry.name);
        } catch (err) {
          const code=(err as {response?:{error_code?:number}}).response?.error_code;
          console.warn("[articles] review/delivery unavailable",entry.name,code ?? "local");
          retryAfter.set(entry.name,Date.now()+5*60_000);
        }
      }
    } catch (e) { if ((e as NodeJS.ErrnoException).code!=="ENOENT") console.warn("[articles] spool unavailable"); }
    finally {active=false;}
  }
  async function list(ctx:Context) {
    if (!privateOwner(ctx)) return;
    if (ctx.callbackQuery) await ctx.answerCbQuery().catch(()=>{});
    const buttons=[];
    try {
      const dirs=await readdir(root,{withFileTypes:true});
      for (const dir of dirs.sort((a,b)=>b.name.localeCompare(a.name))) {
        if (!dir.isDirectory() || !articleId.test(dir.name)) continue;
        const v=await load(dir.name).catch(()=>null);
        if (!v || !isReview(v) || await read(named(v,"decision"))) continue;
        buttons.push([{text:v.article.title.slice(0,58)+" · v"+v.article.revision,callback_data:"art:view:"+ref(v)}]);
        if (buttons.length>=50) break;
      }
    } catch { await ctx.reply("Список статей временно недоступен."); return; }
    if (!buttons.length) {await ctx.reply("Статьи · нет материалов на согласовании.");return;}
    await ctx.reply("Статьи · выберите материал для проверки.",{reply_markup:{inline_keyboard:buttons}});
  }
  bot.command("articles",list);
  bot.action("art:menu",list);
  const stale="Версия устарела или решение уже принято. Актуальный список доступен по /articles.";
  async function decide(v:Version, comment?:string) {
    if (!isReview(v) || !await current(v)) return false;
    return once(named(v,"decision"),{...stamp(v),...(comment ? {action:"changes",comment} : {action:"approve"})});
  }
  bot.action(/^art:(ok|rev|view):(V-\d{6}-ART-\d{1,12}):([0-9a-f]{24})$/,async ctx=>{
    if (!owner || !privateOwner(ctx) || ctx.callbackQuery.message?.chat.id!==owner) {
      await ctx.answerCbQuery("Доступно только владельцу в личном чате.").catch(()=>{}); return;
    }
    await ctx.answerCbQuery().catch(()=>{});
    const [,action,id,hash]=ctx.match;
    try {
      const v=await load(id);
      if (!isReview(v) || !v.hash.startsWith(hash) || await read(named(v,"decision"))) {await ctx.reply(stale);return;}
      if (action==="view") { await preview(v,true); return; }
      const receipt=await read(named(v,"preview"));
      if (receipt?.hash!==v.hash) {await ctx.reply(stale);return;}
      if (action==="ok") {
        if (!await decide(v)) { await ctx.reply(stale);return; }
        await ctx.editMessageReplyMarkup(undefined).catch(()=>{});
        await ctx.reply("Версия одобрена. После подтверждения сайта бот разместит полную статью в канале.");
        return;
      }
      const prompt=await ctx.reply(`Замечания к статье «${v.article.title}», версия ${v.article.revision}. Ответьте на это сообщение текстом или голосом до 90 секунд.`,{reply_markup:{force_reply:true,input_field_placeholder:"Что исправить в статье?"}});
      await once(path.join(root,"feedback-"+prompt.message_id+".json"),{...stamp(v),expires:Date.now()+24*3600_000});
    } catch { await ctx.reply("Не удалось обработать статью. Проверьте её состояние через /articles."); }
  });
  bot.on("message",async(ctx,next)=>{
    const msg=ctx.message;
    if (!privateOwner(ctx) || !("reply_to_message" in msg) || !msg.reply_to_message ||
        (!("voice" in msg) && !("text" in msg))) return next();
    const prompt=msg.reply_to_message.message_id;
    if (!Number.isSafeInteger(prompt)) return next();
    const target=await read(path.join(root,"feedback-"+prompt+".json")).catch(()=>undefined);
    if (!target) return next();
    try {
      const v=await load(String(target.id));
      if (v.hash!==target.hash || !(Number(target.expires)>Date.now()) || await read(named(v,"decision"))) {await ctx.reply(stale);return;}
      const comment=("voice" in msg ? await (options.transcribe ?? transcribeScheduleVoice)(telegram,msg.voice,keys,env.telegramProxyUrl) : msg.text).trim();
      if (!comment || comment.length>4000 || comment.startsWith("/")) {await ctx.reply("Пришлите замечания в ответ на запрос, до 4000 символов.");return;}
      await ctx.reply(await decide(v,comment) ? "Замечания переданы автору. Новая версия снова придёт на согласование." : stale);
    } catch { await ctx.reply("Не удалось обработать замечания. Ответьте текстом на запрос или повторно откройте /articles."); }
  });
  return {poll,start() {void poll();return setInterval(poll, 20_000);}};
}
