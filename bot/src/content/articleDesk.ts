import { randomUUID } from "node:crypto";
import { mkdir, lstat, readdir, link, unlink, writeFile, chmod, readFile } from "node:fs/promises";
import path from "node:path";
import type { Context, Telegraf } from "telegraf";
import { resolveBotCreatorTelegramUserId } from "../admin/cartelAuth.js";
import type { EnvShape } from "../env.js";
import type { AiEnvKeys } from "../llm/keys.js";
import { transcribeScheduleVoice } from "../modules/schedule/voice.js";
import { digest, articleWords, MAX_WORDS, articleId, loadVersion, renderArticle, sendArticle, type Version } from "./articleRich.js";

import {loadNextPublishedAnnounce} from "../modules/broadcaster/lastMeetingAnnounce.js";
import {fetchClubMeeting,readQuestionFocus} from "../modules/preflightPoster/registerMeetingQuestions.js";
import {evaluateSheetAnnouncementTime} from "../modules/preflightPoster/fetchAnnouncementSheet.js";

const genres={
  feature:"Художественно-публицистический",
  info:"Информационный",
  guide:"Гайды",
  list:"Подборки и рейтинги",
  case:"Разборы и кейсы",
} as const;
type Genre=keyof typeof genres;
const genreKeys=Object.keys(genres) as Genre[];
const genreHint="История с героем, факты и цифры, пошаговый гайд, подборка или разбор конкретного случая.";
type Options = {next?:Next; lookup?:typeof fetchClubMeeting; focus?:typeof readQuestionFocus; root?:string; channel?:string; transcribe?:typeof transcribeScheduleVoice};
type RecordFile = Record<string, unknown>;
function named(v:Version, kind:string) { return path.join(v.dir, kind+"-"+v.article.revision+".json"); }
function ownerDraft(v:Version) {
  const a=v.article;
  return a.format===format && a.ownerChoice===true && a.editorAccepted===false && /^[0-9a-f]{64}$/.test(a.notesHash??"");
}
async function editorNotes(v:Version) {
  if(!ownerDraft(v))return;
  const file=named(v,"notes"),info=await lstat(file);
  if(!info.isFile()||info.size>40000)throw Error("Invalid editorial notes");
  const raw=await readFile(file);
  if(digest(raw)!==v.article.notesHash)throw Error("Editorial notes changed");
  const data=JSON.parse(raw.toString("utf8")) as {remarks:string[]};
  if(!Array.isArray(data.remarks)||data.remarks.some(x=>typeof x!=="string"))throw Error("Invalid remarks");
  const lines=data.remarks.map(x=>"• "+x);
  if(!v.article.reviewedByEditor)lines.unshift("Редактор ещё не закончил проверку. Сайт ждёт её завершения.");
  if(!v.article.blocks.some(b=>b.type==="image"))lines.unshift("Иллюстрации пока нет. При одобрении в канал уйдёт только текст.");
  return lines;
}
function isReview(v:Version) {
  return articleWords(v.article)<=MAX_WORDS && v.article.status==="review" &&
    (ownerDraft(v) || (v.article.ownerChoice===undefined && v.article.editorAccepted!==false && v.article.reviewedByEditor===true));
}
// Legacy, already approved articles retain their receipts. Pending drafts need the new topic check.
function readyForReview(v:Version) {
  return isReview(v) && (ownerDraft(v) || (v.article.format!==format || v.article.languageChecked===true) && "topicChecked" in v.article && v.article.topicChecked===true);
}
function ref(v:Version) { return v.article.id+":"+v.hash.slice(0,24); }
function stamp(v:Version) { return {id:v.article.id, revision:v.article.revision, hash:v.hash, at:new Date().toISOString()}; }

async function read(file:string): Promise<RecordFile | undefined> {
  try { return JSON.parse(await readFile(file,"utf8")); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}

// A hard link publishes the complete record exactly once, even on concurrent callbacks.
async function once(file:string, record:RecordFile): Promise<boolean> {
  // Inherit the spool's group even when a legacy meeting directory lost setgid.
  const tmp = path.join(file.startsWith(spool+"/") ? spool : path.dirname(file), "."+randomUUID()+".tmp");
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

const spool="/var/lib/vernatun-articles";
const format="meeting-hy-ru-v1";
type Publication={approvedAt?:string;meetingStart:number; topicTitle?:string|null; publishedAt:string};
type Next=()=>Promise<Publication|null>;
const normalize=(title:string)=>title.normalize("NFC").toLowerCase().trim().replace(/\s+/gu," ");
function identity(a:Publication|null) {
  if (!a?.topicTitle || !Number.isFinite(a.meetingStart) || !(a.meetingStart>Date.now()) ||
      !(Date.parse(a.publishedAt)<=Date.now())) return;
  const approved=Date.parse(a.approvedAt ?? a.publishedAt);
  if (!Number.isFinite(approved) || approved>Date.parse(a.publishedAt)) return;
  const local=new Date(a.meetingStart+10800000).toISOString().slice(0,16).replace(/\D/g,"");
  return {id:"V-"+local.slice(0,6)+"-ART-"+local.slice(6), title:a.topicTitle, start:a.meetingStart, publishedAt:a.publishedAt, due:approved+86_400_000};
}
type Meeting=NonNullable<ReturnType<typeof identity>>;
async function pinned(root:string,m:Meeting) {
  const meta=await read(path.join(root,m.id,"meta.json"));
  return meta?.kind==="meeting" && meta.id===m.id && meta.start===m.start && meta.title===m.title;
}

export async function seedMeeting(root:string,m:Meeting,url:string,lookup=fetchClubMeeting,focus=readQuestionFocus) {
  const dir=path.join(root,m.id);
  if (await pinned(root,m)) return true;
  const row=await lookup(url);
  if (!row.ok) return false;
  const e=row.event;
  if (normalize(e.topic)!==normalize(m.title) ||
      evaluateSheetAnnouncementTime(e,new Date(m.start-1))!=="future" ||
      evaluateSheetAnnouncementTime(e,new Date(m.start))!=="stale") return false;
  const note=await focus(e.topic,e.date,e.time);
  if (m.start<=Date.now()) return false;
  await mkdir(dir,{recursive:true,mode:0o750});
  if (!(await lstat(dir)).isDirectory()) throw Error("Invalid meeting directory");
  // Keep the parent's inherited setgid. chmod by a non-member can silently strip it.
  // The importer runs with the editorial group and checks permissions before handoff.
  await once(path.join(dir,"meta.json"),{...m,kind:"meeting",tag:"Жизнь диаспоры",focus:note,status:"planned"});
  return pinned(root,m);
}

const kickoff=new WeakMap<Telegraf,(owner:number,hash:string)=>Promise<void>>();
export function onVocabularyReady(bot:Telegraf,fn:(owner:number,hash:string)=>Promise<void>) {kickoff.set(bot,fn);}

export async function vocabularySource(root=spool,next:Next=loadNextPublishedAnnounce) {
  const m=identity(await next());
  if (!m || !await pinned(root,m)) return null;
  const v=await loadVersion(root,m.id).catch(()=>null);
  if (!v || !isReview(v)) return null;
  const [decision,site,tg]=await Promise.all(["decision","site","telegram"].map(k=>read(named(v,k))));
  if (!decision || decision.action!=="approve" || !site || !tg ||
      ![decision,site,tg].every(r=>r.hash===v.hash && r.id===m.id && r.revision===v.article.revision) ||
      String(site.url).replace(/\/$/,"")!=="https://vernatunspeakclub.com/articles/"+v.article.slug ||
      !/^https:\/\/t\.me\/mosarmclub\/\d+$/.test(String(tg.url))) return null;
  const lines=v.article.blocks.flatMap(b=>b.type==="image"?[]:[b.text]);
  const count=v.article.format===format ? 14 : 7;
  if (lines.at(-count-1)!=="7 вопросов для обсуждения") return null;
  const questions=lines.slice(-count).join("\n");
  return {topicTitle:m.title, publishedAt:m.publishedAt, hash:v.hash,
    announceText:["Тема: "+m.title, v.article.title, v.article.description, "Вопросы для обсуждения",questions,
      lines.slice(0,-count-1).join("\n")].join("\n").slice(0,8000),
    claim:()=>once(named(v,"vocabulary"),stamp(v))};
}

export function registerArticleDesk(bot:Telegraf, env:EnvShape, keys:AiEnvKeys, options:Options={}) {
  const owner = resolveBotCreatorTelegramUserId(env);
  const root = options.root ?? spool;
  const next=options.next ?? loadNextPublishedAnnounce;
  const eligible=async(id:string)=>{
    const m=identity(await next());
    return !!m && m.id===id && await pinned(root,m);
  };
  const channel = (options.channel ?? process.env.VERNATUN_ARTICLE_CHANNEL)?.trim();
  const telegram = bot.telegram;
  const privateOwner = (ctx:Context) => !!owner && ctx.chat?.type==="private" && ctx.chat.id===owner && ctx.from?.id===owner && !ctx.from.is_bot;
  const load = async(id:string) => {
    if (!articleId.test(id) || !await eligible(id)) throw Error("Expired meeting");
    return loadVersion(root,id);
  };
  const current = async (v:Version) => (await load(v.article.id)).hash===v.hash;
  const busy = new Set<string>();
  const requestFile=(id:string)=>path.join(root,id,"article-request.json");
  const replaced=async(v:Version)=>v.article.format!==format && !!await read(requestFile(v.article.id));
  // Each generation has its own checkpoints. Never overwrite an approval or a
  // submitted correction. A later full restart takes priority over corrections.
  async function generation(dir:string,base:number,vote?:RecordFile) {
    let n=vote?.scope==="fresh"?1:0;
    while (await read(path.join(dir,`article-fresh-${base}-${n+1}.json`))) n++;
    return n;
  }
  async function restart(m:Meeting,v:Version|null,at:number,genre:Genre) {
    const dir=path.join(root,m.id);
    const base=v?.article.revision??0;
    const vote=v && await read(named(v,"decision"));
    if (v && (vote?.action==="approve" || await read(named(v,"telegram")) ||
        await read(named(v,"telegram-sending")) || await read(named(v,"site")))) return "approved";
    const record={id:m.id,revision:base,hash:v?.hash??"",action:"changes",scope:"fresh",at,genre};
    if (v && !vote) {
      if (await once(named(v,"decision"),record)) return "fresh";
      return "raced";
    }
    if (v && (vote?.action!=="changes" || vote.hash!==v.hash)) return "mismatch";
    const n=await generation(dir,base,vote??undefined);
    // Duplicate taps are rejected by the menu fingerprint and the atomic receipt.
    return await once(path.join(dir,`article-fresh-${base}-${n+1}.json`),record)?"fresh":"queued";
  }
  async function enqueue(m:Meeting,manual:boolean,genre:Genre,key:string,at=Date.now()) {
    if (!manual && Date.now()<m.due) return "waiting";
    if (!await seedMeeting(root,m,env.announceSheetWebAppUrl,options.lookup,options.focus)) return "mismatch";
    const check=identity(await next());
    if (!check || check.id!==m.id || check.title!==m.title || check.publishedAt!==m.publishedAt) return "mismatch";
    const existing=await loadVersion(root,m.id).catch((err)=>{
      if ((err as NodeJS.ErrnoException).code!=="ENOENT") throw err;
      return null;
    });
    if (await choiceKey(m,manual)!==key) return "raced";
    if (manual && (existing || await read(requestFile(m.id)))) {
      const result=await restart(m,existing,at,genre);
      // The importer may just have finished an older correction. In that case
      // also supersede its newly arrived revision, subject to the same vote guard.
      const marker=path.join(root,m.id,".article-importing");
      for (let i=0;i<80;i++) {
        const importing=await read(marker);
        if (!importing || Date.now()-Number(importing.at)>10000) break;
        if (i===79) throw Error("Importer busy");
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      const latest=await loadVersion(root,m.id).catch((err)=>{
        if ((err as NodeJS.ErrnoException).code!=="ENOENT") throw err;
        return null;
      });
      if (latest && (latest.hash!==existing?.hash || result==="raced")) return restart(m,latest,at,genre);
      return result;
    }
    if (existing) {
      const vote=await read(named(existing,"decision"));
      if (vote?.action==="approve" || await read(named(existing,"telegram"))) return "approved";
      if (vote?.action==="changes") return "queued";
      if (existing.article.format===format) return "ready";
    }
    const created=await once(requestFile(m.id),{id:m.id,format,mode:manual?"manual":"auto",due:m.due,at,genre});
    return created?"started":"queued";
  }
  const stages:Record<string,string>={
    questions:"Обновляю семь вопросов и проверяю переводы. Статья, иллюстрации и словарь сохранены.",
    agenda:"Сверяю тему и примечание в расписании.",
    writing:"Проверяю источники и пишу текст.",
    planning:"Выбираю фрагменты статьи для новых иллюстраций. Текст сохранён.",
    photos:"Ищу фотографии и картины к конкретным абзацам. На поиск отвожу до минуты.",
    illustrating:"Подходящего кадра не нашлось. Создаю иллюстрацию к тексту.",
    polishing:"Выбираю иллюстрации и проверяю подписи.",
    checking:"Сверяю факты, пять слов и семь пар вопросов.",
    repair:"Вношу правки редактора в отдельные части статьи.",
    ready:"Проверка пройдена. Подготавливаю превью.",
  };
  const reasons:Record<string,string>={
    questions:"Не удалось получить семь новых вопросов с переводом. Статья сохранена.",
    photos:"Пока нет подходящей иллюстрации с проверенной подписью.",
    illustrating:"Не удалось подготовить иллюстрацию. Текст сохранён.",
    language:"Нужна дополнительная проверка слов или переводов.",
    sources:"Пока не удалось подтвердить факты по источникам.",
    review:"Остались замечания редактора.",
    agenda:"Проверка расписания не завершилась или примечание изменилось.",
    timeout:"Этап занял слишком много времени.",
    service:"Сервис подготовки временно недоступен.",
    format:"Черновик не прошёл проверку формата.",
  };
  const issueNames:Record<string,string>={
    genreFit:"соответствие жанру",angleFit:"повтор сюжета",facts:"факты и источники",images:"иллюстрации",captions:"подписи",
    layout:"вёрстка",copy:"текст",meeting:"тема встречи",armenian:"армянский язык",
    focusUsed:"пояснение к теме",noFoodDrift:"уход от темы",questions:"вопросы",
    translations:"перевод",vocabulary:"словарь B1–B2",feedbackApplied:"учёт замечаний",
  };
  const stepNames:Record<string,string>={
    questions:"обновление семи вопросов",agenda:"сверка расписания",writing:"текст и источники",planning:"план иллюстраций",
    photos:"поиск фото",polishing:"проверка фото",illustrating:"создание рисунка",
    checking:"проверка редактора",repair:"исправление замечаний",ready:"передача в бот",
  };
  const windowMs=600_000;
  let alarm:ReturnType<typeof setTimeout>|undefined, alarmKey="";
  let finalCheck:ReturnType<typeof setTimeout>|undefined;
  function watch(m:Meeting,until:number) {
    const key=m.id+"-"+until;
    if(alarmKey===key||until<=Date.now()||until>=m.start)return;
    if(alarm)clearTimeout(alarm);
    if(finalCheck)clearTimeout(finalCheck);
    alarmKey=key;
    // Do not wait a full 20 s for the regular poll near the cutoff.
    if(until-Date.now()>5000){
      finalCheck=setTimeout(()=>{if(alarmKey===key)void poll();},until-Date.now()-5000);
      finalCheck.unref();
    }
    alarm=setTimeout(()=>{
      alarmKey="";
      void eligible(m.id).then(async ok=>{
        if(!ok)return;
        await reportDelay(m);
        await poll();
      }).catch(()=>console.warn("[articles] timer unavailable"));
    },until-Date.now());
    alarm.unref();
  }
  async function progress(m:Meeting) {
    const dir=path.join(root,m.id);
    const current=await read(path.join(dir,"article.json"));
    const base=Number(current?.revision??0),rev=base+1;
    const vote=current && await read(path.join(dir,"decision-"+base+".json"));
    if (vote?.action==="approve" || (current?.format===format && vote?.action!=="changes")) return;
    const n=await generation(dir,base,vote);
    const raw=await read(path.join(dir,"article-status.json"));
    const state=raw?.revision===rev && (raw.generation??0)===n && Number.isSafeInteger(raw.cycle) &&
      Number(raw.cycle)>=0 && typeof raw.stage==="string" ? raw:undefined;
    const fresh=n?"-fresh-"+n:"";
    let receipt=n && !(n===1 && vote?.scope==="fresh") ? await read(path.join(dir,`article-fresh-${base}-${n}.json`)) :
      vote??await read(requestFile(m.id));
    if(!receipt && !state)return;
    let cycle=0;
    for(;;) {
      const ticket=await read(path.join(dir,`article-retry-${rev}-${cycle}${fresh}.json`));
      if(!ticket || ticket.id!==m.id || ticket.revision!==rev || ticket.cycle!==cycle || (ticket.generation??n)!==n)break;
      receipt=ticket;
      cycle++;
    }
    const s=state?.cycle===cycle?state:undefined;
    const suffix=rev+"-"+cycle+fresh;
    const retryFile=path.join(dir,"article-retry-"+suffix+".json");
    const start=typeof receipt?.at==="string"?Date.parse(receipt.at):Number(receipt?.at);
    const timed=Number.isFinite(start)&&start>0;
    const now=Date.now(),until=start+windowMs;
    const stopped=s?.stage==="paused";
    const expired=s?.reason==="deadline" || (!stopped && timed && now>=until);
    const paused=stopped||expired,retry=!paused && s?.stage==="retry";
    if(!paused && timed)watch(m,until);
    if(!s&&!expired)return;
    const stage=String(s?.stage??"queued");
    const last=String(s?.last??stage);
    const issues=Array.isArray(s?.issues)?s.issues.filter((k):k is string=>typeof k==="string"&&Object.prototype.hasOwnProperty.call(issueNames,k)).map(k=>issueNames[k]):[];
    const detail=issues.length?"Замечания редактора — "+issues.join(", ")+".":"";
    const reason=reasons[String(s?.reason)]??"";
    const place=stepNames[last]??"ожидание запуска службы";
    let text:string;
    if(expired){
      text=`Прошло 10 минут. Подготовка остановлена. Этап — ${place}.`+
        (detail?" "+detail:reason?" "+reason:"")+" «Продолжить» даст ещё 10 минут с сохранением наработок.";
    } else if(paused||retry) {
      text=(detail||reason||"Проверка не завершена.")+(paused?
        " Подготовка приостановлена. «Продолжить» сохранит наработки. «Статья сейчас» начнёт с нуля.":
        " Повторю автоматически в пределах текущих 10 минут.");
    } else {
      text=stages[stage]??"Подготовка продолжается.";
      if(detail)text+=" "+detail;
    }
    const elapsed=Math.floor((now-Number(s?.at))/60000);
    if(!paused&&!retry&&elapsed>=1)text+=` Этап длится ${elapsed} мин.`;
    if(timed&&!paused)text+=` Всего прошло ${Math.max(0,Math.floor((now-start)/60000))} из 10 мин.`;
    const kind=paused?"paused":retry?"retry":"delay";
    return {text,
      restart:paused?{retryFile,callback:`art:retry:${m.id}:${suffix}`,record:{id:m.id,revision:rev,cycle,generation:n,at:now}}:undefined,
      notice:paused||retry||elapsed>=2 ? path.join(dir,"article-notice-"+suffix+"-"+kind+".json") : undefined};
  }
  const sendingNotices=new Set<string>();
  async function reportDelay(m:Meeting) {
    if (!owner) return;
    const p=await progress(m);
    if (!p?.notice || sendingNotices.has(p.notice)) return;
    sendingNotices.add(p.notice);
    try {
      if(await read(p.notice)) return;
      const markup=p.restart?{text:"Продолжить",callback_data:p.restart.callback}:{text:"Статус статьи",callback_data:"art:menu"};
      await telegram.sendMessage(owner,`«${m.title}». ${p.text}`,{reply_markup:{inline_keyboard:[[markup]]}});
      await once(p.notice,{at:Date.now()});
    } finally {sendingNotices.delete(p.notice);}
  }
  const choosing=new Set<string>();
  async function choiceKey(m:Meeting,manual:boolean) {
    const dir=path.join(root,m.id);
    const article=await read(path.join(dir,"article.json"));
    const base=Number(article?.revision??0);
    const vote=base?await read(path.join(dir,"decision-"+base+".json")):undefined;
    const request=await read(requestFile(m.id));
    const generationNo=await generation(dir,base,vote);
    return digest(Buffer.from(JSON.stringify([m.id,m.title,m.publishedAt,manual,base,vote,request,generationNo]))).slice(0,24);
  }
  async function askGenre(m:Meeting,manual:boolean) {
    if(!owner)return;
    if(!await seedMeeting(root,m,env.announceSheetWebAppUrl,options.lookup,options.focus))return "mismatch";
    const dir=path.join(root,m.id);
    const article=await read(path.join(dir,"article.json"));
    if(article) {
      const vote=await read(path.join(dir,"decision-"+article.revision+".json"));
      if(vote?.action==="approve")return "approved";
      if(!manual)return;
    }
    const key=await choiceKey(m,manual);
    const sent=path.join(dir,"genre-prompt-"+key+".json");
    if(!manual && (await read(requestFile(m.id)) || await read(sent)))return;
    const rows=genreKeys.map(genre=>[{text:genres[genre],callback_data:"art:genre:"+(manual?"m":"a")+":"+genre+":"+key}]);
    const intro=manual?"Выбери жанр новой статьи":"Пора подготовить статью. Выбери жанр";
    const message=await telegram.sendMessage(owner,intro+" «"+m.title+"».\n\n"+genreHint+
      "\n\nПосле выбора начну с нуля. На подготовку — до 10 минут.",{reply_markup:{inline_keyboard:rows}});
    if(!manual)await once(sent,{id:m.id,at:Date.now(),messageId:message.message_id});
    return "sent";
  }
  async function manualArticle(ctx:Context) {
    if (!privateOwner(ctx)) {
      if (ctx.callbackQuery) await ctx.answerCbQuery("Только для владельца в личке.").catch(()=>{});
      return;
    }
    if (ctx.callbackQuery) await ctx.answerCbQuery().catch(()=>{});
    try {
      const m=identity(await next());
      if (!m) {await ctx.reply("Пока нет опубликованного анонса предстоящей встречи.");return;}
      const result=await askGenre(m,true);
      if (result==="approved")await ctx.reply("Статья уже одобрена. Повторного выпуска не будет.");
      if (result==="mismatch")await ctx.reply("Анонс и расписание пока не совпадают. Задание не создано.");
    } catch {await ctx.reply("Не удалось открыть выбор жанра. Повтори через /article.");}
  }
  bot.action(/^art:genre:(a|m):([a-z]+):([0-9a-f]{24})$/,async ctx=>{
    const received=Date.now();
    await ctx.answerCbQuery().catch(()=>{});
    if(!privateOwner(ctx)||ctx.callbackQuery.message?.chat.id!==owner)return;
    const manual=ctx.match[1]==="m",genre=ctx.match[2] as Genre,key=ctx.match[3]!;
    if(!genreKeys.includes(genre))return;
    const m=identity(await next().catch(()=>null));
    if(!m){await ctx.reply("Эта встреча уже недоступна. Проверь /articles.");return;}
    if(choosing.has(m.id))return;
    choosing.add(m.id);
    try {
      if(!await pinned(root,m)||await choiceKey(m,manual)!==key){
        await ctx.reply("Этот выбор уже неактуален. Для новой статьи нажми /article.");return;
      }
      const status=await enqueue(m,manual,genre,key,received);
      if(status==="fresh"||status==="started"){
        watch(m,received+windowMs);
        await ctx.editMessageReplyMarkup(undefined).catch(()=>{});
        await ctx.reply("Готовлю статью «"+m.title+"» с нуля. Жанр — "+genres[genre]+". В течение 10 минут пришлю результат на согласование.",
          {reply_markup:{inline_keyboard:[[{text:"Статус статьи",callback_data:"art:menu"}]]}});
      }else await ctx.reply(status==="approved"?"Статья уже одобрена.":"Состояние статьи изменилось. Проверь /articles.");
    }catch{await ctx.reply("Не удалось подтвердить выбор. Проверь /articles.");}
    finally{choosing.delete(m.id);}
  });
  bot.action(/^art:retry:V-\d{6}-ART-\d{6}:\d+-\d+(?:-fresh-\d+)?$/,async ctx=>{
    await ctx.answerCbQuery().catch(()=>{});
    if (!privateOwner(ctx)) return;
    try {
      const m=identity(await next());
      const retry=m && await pinned(root,m) && (await progress(m))?.restart;
      if (!m || !retry || retry.callback!==ctx.match[0]) {await ctx.reply(stale);return;}
      const claimed=await once(retry.retryFile,retry.record);
      if(claimed)watch(m,retry.record.at+windowMs);
      await ctx.reply(claimed?"Возобновляю с сохранённого этапа. Новый лимит — 10 минут.":"Повторная попытка уже в очереди.");
    } catch {await ctx.reply("Не удалось возобновить подготовку. Проверьте /articles.");}
  });
  bot.command("article",manualArticle);
  bot.action("art:now",manualArticle);
  async function preview(v:Version, explicit=false) {
    if (!owner || !readyForReview(v) || await replaced(v) || busy.has(v.hash) || await read(named(v,"decision"))) return;
    const receipt = named(v,"preview");
    if (!explicit && await read(receipt)) return;
    if (busy.has(v.hash)) return;
    busy.add(v.hash);
    try {
      const content = await renderArticle(v);
      if (!await current(v) || await read(named(v,"decision"))) return;
      const messageId = await sendArticle(telegram,owner,content,{key:ref(v),revision:v.article.revision,notes:await editorNotes(v)});
      await once(receipt,{...stamp(v),messageId});
    } finally { busy.delete(v.hash); }
  }
  async function publish(v:Version, d:RecordFile) {
    if (!owner || channel !== "@mosarmclub" || !isReview(v) || d.hash!==v.hash || d.action!=="approve" ||
        d.id!==v.article.id || d.revision!==v.article.revision || await read(named(v,"telegram"))) return;
    const site = await read(named(v,"site"));
    const expected = "https://vernatunspeakclub.com/articles/"+v.article.slug;
    const direct=ownerDraft(v) && d.scope==="asShown" && (await read(named(v,"preview")))?.hash===v.hash;
    if (ownerDraft(v) && !direct) return;
    if (site ? site.id!==v.article.id || site.revision!==v.article.revision || site.hash!==v.hash ||
        (site.url!==expected && site.url!==expected+"/") : !direct) return;
    const lock = named(v,"telegram-sending");
    if (await read(lock)) return;
    const content = await renderArticle(v);
    if (!await current(v) || !await once(lock,stamp(v))) return;
    try {
      const messageId = await sendArticle(telegram,channel,content);
      const url = "https://t.me/"+channel.slice(1)+"/"+messageId;
      await once(named(v,"telegram"),{...stamp(v),url,messageId});
      await telegram.sendMessage(owner,`Статья «${v.article.title}» опубликована.\n${url}${site?"\n"+site.url:""}`).catch(()=>{});
    } catch (e) {
      const code = (e as {response?:{error_code?:number}}).response?.error_code;
      // Retry only a definite rate-limit rejection. Unknown outcomes could be live posts.
      if (code===429) { await unlink(lock); return; }
      await once(named(v,"telegram-error"),{...stamp(v),code:code ?? "uncertain"});
      await telegram.sendMessage(owner,`Публикация «${v.article.title}» в Telegram не подтверждена. Проверьте канал перед повторной отправкой.`).catch(()=>{});
    }
  }
  let active = false;
  const retryAfter = new Map<string,number>();
  async function poll() {
    if (active || !owner) return;
    active=true;
    try {
      const m=identity(await next());
      if (!m || (retryAfter.get(m.id) ?? 0)>Date.now()) return;
      const known=await pinned(root,m);
      if (!known && Date.now()<m.due) return;
      if (Date.now()>=m.due && !await read(requestFile(m.id))) {
        retryAfter.set(m.id,Date.now()+180_000);
        if (await askGenre(m,false)==="mismatch") return;
        retryAfter.delete(m.id);
      }
      if (known) await reportDelay(m).catch(()=>console.warn("[articles] status unavailable"));
      const v=await loadVersion(root,m.id);
      if (!isReview(v)) return;
      const d=await read(named(v,"decision"));
      // Resume just the owner's paused question replacement from the old worker.
      if(m.id==="V-202612-ART-222000" && v.article.revision===16 && ownerDraft(v) &&
          d?.id===m.id && d.revision===16 && d.hash===v.hash && d.action==="changes" && d.scope==="owner" &&
          normalize(String(d.comment))==="обнови только вопросы" && (await read(named(v,"preview")))?.hash===v.hash &&
          !await read(named(v,"telegram")) && !await read(named(v,"site")) && !await read(named(v,"telegram-sending"))) {
        const state=await read(path.join(v.dir,"article-status.json"));
        if(state?.stage==="paused" && state.reason==="format" && state.revision===17 && state.cycle===1 &&
           (state.generation??0)===0 && !await generation(v.dir,16,d) && await current(v)) {
          const retry=(await progress(m))?.restart;
          if(retry?.record.cycle===1 && retry.record.generation===0 && await once(retry.retryFile,retry.record))
            watch(m,retry.record.at+windowMs);
        }
        return;
      }
      if (!d) await preview(v);
      else if (d.action==="approve") {
        await publish(v,d);
        const start=kickoff.get(bot);
        if (start && !await read(named(v,"vocabulary"))) {
          const source=await vocabularySource(root,next);
          if (source && source.hash===v.hash && await source.claim())
            void start(owner,v.hash).catch(()=>console.warn("[articles] vocabulary unavailable"));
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
      const meeting=identity(await next());
      const dirs=await readdir(root,{withFileTypes:true});
      for (const dir of dirs.sort((a,b)=>b.name.localeCompare(a.name))) {
        if (meeting?.id!==dir.name || !dir.isDirectory() || !articleId.test(dir.name)) continue;
        const v=await load(dir.name).catch(()=>null);
        if (!v || !readyForReview(v) || await replaced(v) || await read(named(v,"decision"))) continue;
        buttons.push([{text:v.article.title.slice(0,58)+" · v"+v.article.revision,callback_data:"art:view:"+ref(v)}]);
        if (buttons.length>=50) break;
      }
    } catch { await ctx.reply("Список статей временно недоступен."); return; }
    if (!buttons.length) {
      const m=identity(await next());
      if (!m) {await ctx.reply("Пока нет опубликованного анонса предстоящей встречи.");return;}
      const scheduled=new Date(m.due).toLocaleString("ru-RU",{timeZone:"Europe/Moscow",dateStyle:"short",timeStyle:"short"});
      const state=await progress(m);
      const currentDraft=await read(path.join(root,m.id,"article.json"));
      const vote=currentDraft && await read(path.join(root,m.id,"decision-"+currentDraft.revision+".json"));
      if (vote?.action==="approve") {await ctx.reply("Статья уже одобрена.");return;}
      const waitingForGenre=!currentDraft && !await read(requestFile(m.id)) &&
        await read(path.join(root,m.id,"genre-prompt-"+await choiceKey(m,false)+".json"));
      const status=state?.text ?? (waitingForGenre?"Выбери жанр через «Статья сейчас».":await read(requestFile(m.id)) || vote?.action==="changes" ? "Задание в очереди." :
        m.due>=m.start ? "До встречи меньше суток. Доступен ручной запуск." : "Автозапуск "+scheduled+" МСК.");
      const row=[{text:"📝 Статья сейчас",callback_data:"art:now"}];
      if (state?.restart) row.unshift({text:"Продолжить",callback_data:state.restart.callback});
      await ctx.reply(`«${m.title}». ${status}`,{reply_markup:{inline_keyboard:[row]}});

      return;
    }
    buttons.push([{text:"📝 Статья сейчас",callback_data:"art:now"}]);
    await ctx.reply("Нажми на заголовок для просмотра. «Статья сейчас» откроет выбор жанра для новой статьи.",{reply_markup:{inline_keyboard:buttons}});
  }
  bot.command("articles",list);
  bot.action("art:menu",list);
  const stale="Версия устарела или решение уже принято. Актуальный список доступен по /articles.";
  async function decide(v:Version, comment?:string, images=false, resume=false) {
    if (!readyForReview(v) || await replaced(v) || !await current(v)) return false;
    if (ownerDraft(v)) {
      if(resume) await editorNotes(v);
      const action=resume?{action:"changes",scope:"editor"}:comment?{action:"changes",scope:"owner",comment}:{action:"approve",scope:"asShown"};
      return once(named(v,"decision"),{...stamp(v),...action});
    }
    if(resume)return false;
    return once(named(v,"decision"),{...stamp(v),...(comment ? {action:"changes",comment,...(images?{scope:"images"}:{})} : {action:"approve"})});
  }
  bot.action(/^art:(ok|rev|img|view|go):(V-\d{6}-ART-\d{1,12}):([0-9a-f]{24})$/,async ctx=>{
    if (!owner || !privateOwner(ctx) || ctx.callbackQuery.message?.chat.id!==owner) {
      await ctx.answerCbQuery("Доступно только владельцу в личном чате.").catch(()=>{}); return;
    }
    await ctx.answerCbQuery().catch(()=>{});
    const [,action,id,hash]=ctx.match;
    try {
      const v=await load(id);
      if (!readyForReview(v) || await replaced(v) || !v.hash.startsWith(hash) || await read(named(v,"decision"))) {await ctx.reply(stale);return;}
      if (action==="view") { await preview(v,true); return; }
      const receipt=await read(named(v,"preview"));
      if (receipt?.hash!==v.hash) {await ctx.reply(stale);return;}
      if (action==="go") {
        if (!ownerDraft(v) || !await decide(v,undefined,false,true)) {await ctx.reply(stale);return;}
        await ctx.editMessageReplyMarkup(undefined).catch(()=>{});
        await ctx.reply("Продолжаю работу с этой версией по замечаниям редактора. Пришлю результат в течение 10 минут.");
        await poll();
        return;
      }
      if (action==="img" && ownerDraft(v)) {await ctx.reply(stale);return;}
      if (action==="ok") {
        if (!await decide(v)) { await ctx.reply(stale);return; }
        await ctx.editMessageReplyMarkup(undefined).catch(()=>{});
        if (ownerDraft(v)) {
          await ctx.reply("Версия одобрена. Отправляю её в канал без правок и служебных комментариев.");
          const approved=await read(named(v,"decision"));
          if(approved)await publish(v,approved);
          return;
        }
        await ctx.reply("Версия одобрена. После подтверждения сайта бот разместит полную статью в канале.");
        return;
      }
      const images=action==="img";
      const label=ownerDraft(v)?"Внесу только твои правки. Замечания редактора автору не передам.":images?"Иллюстрации. Текст, словарь и вопросы сохранятся. В ответе можно описать желаемый сюжет или просто написать «Замени фото».":"Замечания к тексту и иллюстрациям.";
      const prompt=await ctx.reply(`${label} «${v.article.title}», версия ${v.article.revision}. Принимаю текст и голосовые сообщения до 90 секунд.`,{reply_markup:{force_reply:true,input_field_placeholder:images?"Пожелания к иллюстрациям":"Замечания к статье"}});
      await once(path.join(root,"feedback-"+prompt.message_id+".json"),{...stamp(v),images,expires:Date.now()+24*3600_000});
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
      const images=target.images===true;
      const note=!images && normalize(comment).replace(/[.!?]+$/u,"")==="обнови только вопросы"?
        "Обновлю только семь вопросов на армянском и русском. Текст, иллюстрации, словарь и источники сохраню.":ownerDraft(v)?"Приняла. Внесу только твои правки и пришлю новую версию.":images?"Подбираю новые иллюстрации с подписями. Текст останется прежним.":"Замечания переданы редакции. Новая версия придёт на согласование.";
      if (!await decide(v,comment,images)) {await ctx.reply(stale);return;}
      await ctx.reply(note,{reply_markup:{inline_keyboard:[[{text:"Статус статьи",callback_data:"art:menu"}]]}});
    } catch { await ctx.reply("Не удалось обработать замечания. Ответьте текстом на запрос или повторно откройте /articles."); }
  });
  return {poll,start() {void poll();return setInterval(poll, 20_000);}};
}
