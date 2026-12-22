import {strict as assert} from "node:assert";
import fs from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import sharp from "sharp";
import type {Telegraf} from "telegraf";
import type {EnvShape} from "../src/env.js";
import {registerArticleDesk, onVocabularyReady, vocabularySource} from "../src/content/articleDesk.js";
import {articleWords, MAX_WORDS, digest, loadVersion, renderArticle, type ArticleDraft} from "../src/content/articleRich.js";
import {cartelQuickInlineKeyboard} from "../src/help/familyMenu.js";

assert.ok(JSON.stringify(cartelQuickInlineKeyboard({meetingQuestions:true})).includes('"Статьи"'));
assert.ok(!JSON.stringify(cartelQuickInlineKeyboard({})).includes('"Статьи"'));
const root=await fs.mkdtemp(path.join(tmpdir(),"article-desk-"));
const id="V-209912-ART-222000", dir=path.join(root,id), owner=501;
const notices:any[]=[];
const sent:any[]=[], replies:any[]=[], actions:any[]=[];
let receive:any, voiceCount=0;
const bot={
  telegram:{
    callApi:async(method:string,payload:any)=>{assert.equal(method,"sendRichMessage");sent.push(payload);return {message_id:sent.length};},
    sendMessage:async(...args:any[])=>{notices.push(args);return {message_id:700};},
  },
  command:()=>{},action:(key:any,fn:any)=>actions.push([key,fn]),
  on:(_:any,fn:any)=>{receive=fn;},
} as unknown as Telegraf;
const meeting={meetingStart:Date.parse("2099-12-22T20:00:00+03:00"),publishedAt:new Date(Date.now()-3600000).toISOString(),approvedAt:new Date(Date.now()-86400001).toISOString(),topicTitle:"Пока мы вместе"};
let announced=false, starts=0;
const next=async()=>announced?meeting:null;
const row={date:"22.12.99",time:"20:00",place:"Клуб",topic:meeting.topicTitle,note:"PAYMENT"};
const lookup=async()=>({ok:true as const,event:row,brief:""});
const options={root,next,lookup,focus:async()=>"PRIVATE",channel:"@mosarmclub",transcribe:async()=>{voiceCount++;return "Добавить пример";}};
const init=()=>registerArticleDesk(bot,{botCreatorTelegramUserId:owner} as EnvShape,{openaiApiKey:"",polzaApiKey:""},options);
const desk=init();
onVocabularyReady(bot,async()=>{starts++});
const context=(user=owner)=>({
  chat:{type:"private",id:user},from:{id:user},answerCbQuery:async()=>{},editMessageReplyMarkup:async()=>{},
  reply:async(text:string,extra?:any)=>{replies.push({text,extra});return {message_id:100+replies.length};},
});
const click=async(data:string,user=owner)=>{
  const [pattern,handle]=actions.find(([p])=>p instanceof RegExp && p.test(data));
  await handle({...context(user),match:data.match(pattern),callbackQuery:{message:{chat:{id:user}}}});
};
const buttons=(n:number)=>sent[n].reply_markup.inline_keyboard[0].map((b:any)=>b.callback_data);
const write=async(name:string,obj:any)=>fs.writeFile(path.join(dir,name),JSON.stringify(obj));
const read=async(name:string)=>JSON.parse(await fs.readFile(path.join(dir,name),"utf8"));
try{
  await desk.poll();
  await assert.rejects(read("meta.json"));
  announced=true;
  const dueApproval=meeting.approvedAt;
  meeting.approvedAt=meeting.publishedAt;
  const nowHandler=actions.find(([k])=>k==="art:now")[1];
  await desk.poll();
  await nowHandler({...context(992),callbackQuery:{}});
  await assert.rejects(read("meta.json"));
  meeting.approvedAt=dueApproval;
  row.time="19:00";
  await init().poll();
  await assert.rejects(read("meta.json"));
  row.time="20:00";
  await desk.poll();
  const automatic=await read("article-request.json");
  assert.equal(automatic.mode,"auto");
  assert.equal(automatic.due,Date.parse(dueApproval)+86400000);
  await init().poll();
  assert.deepEqual(await read("article-request.json"),automatic);
  await fs.unlink(path.join(dir,"article-request.json"));
  meeting.approvedAt=meeting.publishedAt;
  await Promise.all([nowHandler({...context(),callbackQuery:{}}),nowHandler({...context(),callbackQuery:{}})]);
  assert.equal(replies.filter(x=>x.text.startsWith("Готовлю статью")).length,1);
  const request=await read("article-request.json");
  assert.equal(request.mode,"manual");
  meeting.approvedAt=dueApproval;
  await desk.poll();
  assert.deepEqual(await read("article-request.json"),request);
  const status={revision:1,stage:"checking",cycle:0,reason:"language"};
  await write("article-status.json",status);
  const now=()=>nowHandler({...context(),callbackQuery:{}});
  const menu=()=>actions.find(([k])=>k==="art:menu")[1]({...context(),callbackQuery:{}});
  await menu();
  assert.match(replies.at(-1).text,/семь пар вопросов/);
  await write("article-status.json",{...status,stage:"retry"});
  await desk.poll(); await init().poll();
  assert.equal(notices.length,1);
  assert.equal(notices[0][0],owner);
  assert.match(notices[0][1],/Повторю автоматически/);
  await write("article-status.json",{...status,stage:"paused"});
  await desk.poll(); await desk.poll();
  assert.equal(notices.length,2);
  await nowHandler({...context(992),callbackQuery:{}});
  await assert.rejects(read("article-retry-1-0.json"));
  const retry=notices[1][2].reply_markup.inline_keyboard[0][0].callback_data;
  assert.match(retry,/^art:retry:/);
  await Promise.all([click(retry),click(retry)]);
  assert.equal((await read("article-retry-1-0.json")).revision,1);
  assert.equal(replies.filter(x=>x.text.startsWith("Возобновляю")).length,1);
  // No worker heartbeat is required to enforce a deadline. A retry ticket starts
  // a new clock even when the stale previous state has not yet been replaced.
  const ticket=await read("article-retry-1-0.json");
  const clock=Date.now;
  try {
    Date.now=()=>ticket.at+599999;
    await menu();
    assert.doesNotMatch(replies.at(-1).text,/Прошло 10 минут/);
    Date.now=()=>ticket.at+600000;
    await menu();
    assert.match(replies.at(-1).text,/Прошло 10 минут.*ожидание запуска службы/);
    await write("article-status.json",{...status,cycle:1,stage:"repair",issues:["facts","vocabulary","PRIVATE"]});
    await menu();
    assert.match(replies.at(-1).text,/факты и источники.*словарь/);
    assert.doesNotMatch(replies.at(-1).text,/PRIVATE/);
    const resume=replies.at(-1).extra.reply_markup.inline_keyboard[0][0];
    assert.equal(resume.text,"Продолжить");
    await click(resume.callback_data);
    await click(resume.callback_data);
    assert.equal((await read("article-retry-1-1.json")).cycle,1);
    await menu();
    assert.doesNotMatch(replies.at(-1).text,/Прошло 10 минут/);
  } finally {Date.now=clock;}
  const meta=await read("meta.json");
  assert.equal(meta.focus,"PRIVATE");
  assert.ok(!JSON.stringify(meta).includes("PAYMENT"));
  assert.equal(await vocabularySource(root,next),null);
  await fs.mkdir(path.join(dir,"media"),{recursive:true});
  const jpeg=await sharp({create:{width:120,height:90,channels:3,background:"red"}}).jpeg().toBuffer();
  await fs.writeFile(path.join(dir,"media","image.jpg"),jpeg);
  const article={id,format:"meeting-hy-ru-v1",languageChecked:false,topicChecked:false,title:"Поздравления <на армянском>",revision:1,tag:"Язык",status:"review",slug:"armenian-greetings",description:"Декабрь",reviewedByEditor:false,blocks:[
    {type:"p",text:"Начало"},{type:"image",url:"media/image.jpg",file:"media/image.jpg",sha256:digest(jpeg),alt:"Двое смеются",rights:"Wikimedia Commons",caption:"Встреча друзей",origin:{source:"https://commons.wikimedia.org/wiki/File:Example.jpg"}},{type:"p",text:"Финал"},{type:"h2",text:"5 слов к встрече"},
    ...["տուն [тун] — дом","ընկեր [ынкер] — друг","խոսք [хоск] — слово","օր [ор] — день","սեր [сер] — любовь"].map(text=>({type:"p",text})),
    {type:"h2",text:"7 вопросов для обсуждения"},
    ...Array.from({length:7},(_,i)=>[{type:"p",text:(i+1)+". Ո՞վ է "+(i+1)+"։"},{type:"p",text:"Вопрос "+(i+1)+"?"}]).flat()],
    sources:[{title:"Клуб",url:"https://vernatunspeakclub.com/"}]};
  const boundary=structuredClone(article) as ArticleDraft;
  const first=boundary.blocks[0]!;
  assert.ok(first.type==="p");
  first.text+=" տուն".repeat(720-articleWords(boundary));
  assert.equal(MAX_WORDS,720);
  assert.equal(articleWords(boundary),720);
  const probe={article:boundary,dir,hash:"test"};
  assert.equal((await renderArticle(probe)).minutes,4);
  const finalQuestion=boundary.blocks.at(-1)!;
  assert.ok(finalQuestion.type==="p");
  finalQuestion.text+=" слово";
  assert.equal(articleWords(boundary),721);
  await assert.rejects(renderArticle(probe),/exceeds four minutes/);
  boundary.reviewedByEditor=true;
  await write("article.json",boundary);
  await desk.poll();
  assert.equal(sent.length,0);
  await write("article.json",article);
  await desk.poll();assert.equal(sent.length,0);
  article.reviewedByEditor=true;await write("article.json",article);
  await desk.poll();assert.equal(sent.length,0);
  article.topicChecked=true;await write("article.json",article);
  await desk.poll();assert.equal(sent.length,0);
  article.languageChecked=true;await write("article.json",article);
  await desk.poll();await desk.poll();assert.equal(sent.length,1);
  assert.equal(sent[0].chat_id,owner);
  assert.ok(!sent[0].protect_content, "The owner can forward an automatic preview");
  const rich=JSON.parse(sent[0].rich_message);
  const opening="<h1>Поздравления &lt;на армянском&gt;</h1>\n<p><i>Декабрь</i></p>\n<p>Начало</p>";
  assert.ok(rich.html.startsWith("<p><b>Статья подготовлена на согласование · версия 1 · чтение до 1 мин</b></p>\n"+opening));
  assert.match(rich.html,/Начало[\s\S]*<img src="tg:\/\/photo\?id=pic1"[\s\S]*Финал/);
  assert.ok(rich.html.includes("&lt;на армянском&gt;"));
  assert.match(rich.html,/Источники[\s\S]*vernatunspeakclub\.com[\s\S]*5 слов к встрече[\s\S]*7 вопросов[\s\S]*7. Ո՞վ է 7։<\/p>\s*<p>Вопрос 7\?<\/p>$/);
  assert.ok(rich.html.includes("<figcaption>Встреча друзей</figcaption>"));
  assert.doesNotMatch(rich.html,/Двое смеются|Wikimedia Commons|commons\.wikimedia\.org|Иллюстрация/);
  const mixed=structuredClone(article) as ArticleDraft;
  mixed.tag="Жизнь диаспоры";
  assert.equal(articleWords(mixed),articleWords(article as ArticleDraft));
  mixed.sources.push({title:"Фото",url:"https://commons.wikimedia.org/wiki/File:Example.jpg"},
                     {title:"Кадр",url:"https://example.org/frame.PNG?dl=1"});
  assert.equal((await renderArticle({...probe,article:mixed})).html,rich.html.slice(rich.html.indexOf("<h1>")));
  mixed.sources.shift();
  assert.doesNotMatch((await renderArticle({...probe,article:mixed})).html,/Источники|href=/);
  const named=structuredClone(article) as ArticleDraft;
  const picture=named.blocks[1]!;
  assert.ok(picture.type==="image");
  const drawing=await sharp({create:{width:512,height:512,channels:3,background:"navy"}}).png().toBuffer();
  await fs.writeFile(path.join(dir,"media","drawing.png"),drawing);
  const generated=structuredClone(named);
  const ill=generated.blocks[1]!;
  assert.ok(ill.type==="image");
  ill.url=ill.file="media/drawing.png";
  ill.sha256=digest(drawing);
  ill.caption=ill.rights="Калитка в старом дворе";
  ill.origin={synthetic:true,generator:"image_generation",kind:"illustration",digest:ill.sha256};
  const preview=await renderArticle({...probe,article:generated});
  assert.ok(preview.html.includes("<figcaption>Калитка в старом дворе</figcaption>"));
  assert.doesNotMatch(preview.html,/image_generation|synthetic|Иллюстрация|нейросет|генераци|commons\.wikimedia/iu);
  assert.equal(preview.html.match(/<a href=/g)?.length,1);
  ill.origin.digest="wrong";
  await assert.rejects(renderArticle({...probe,article:generated}),/provenance/);
  picture.caption="Собор, 1991";
  assert.ok((await renderArticle({...probe,article:named})).html.includes("<figcaption>Собор, 1991</figcaption>"));
  assert.equal(rich.media[0].media.media,"attach://pic1");
  assert.ok(Buffer.isBuffer(sent[0].pic1.source));
  const [ok,changes]=buttons(0);
  await click(ok,992);await assert.rejects(read("decision-1.json"));
  await click(changes);assert.ok(replies.at(-1).extra.reply_markup.force_reply);
  await receive({...context(),message:{reply_to_message:{message_id:100+replies.length},voice:{file_id:"mock"}}});
  assert.equal(voiceCount,1);
  assert.equal((await read("decision-1.json")).comment,"Добавить пример");
  article.revision++;await write("article.json",article);
  await desk.poll();await click(ok);await assert.rejects(read("decision-2.json"));
  assert.match(buttons(1)[2],/^art:img:/);
  await click(buttons(1)[2],992);
  await assert.rejects(read("decision-2.json"));
  await click(buttons(1)[2]);
  await receive({...context(),message:{reply_to_message:{message_id:100+replies.length},text:"Покажи момент встречи"}});
  assert.equal((await read("decision-2.json")).action,"changes");
  assert.equal((await read("decision-2.json")).scope,"images");
  // Full restart wins even if an illustration correction is still pending.
  await write("article-status.json",{...status,revision:3,stage:"illustrating",at:Date.now()-125000});
  await desk.poll();await desk.poll();
  assert.equal(notices.length,3);
  assert.match(notices[2][1],/2 мин/);
  await Promise.all([now(),now()]);
  assert.equal(sent.length,2);
  assert.equal(replies.filter(x=>x.text.includes("с нуля")).length,1);
  assert.equal((await read("decision-2.json")).scope,"images");
  assert.equal((await read("article-fresh-2-1.json")).hash,(await loadVersion(root,id)).hash);
  await assert.rejects(read("article-fresh-2-2.json"));
  await menu();assert.doesNotMatch(replies.at(-1).text,/иллюстрацию/);
  await click(buttons(1)[0]);assert.match(replies.at(-1).text,/устарела/);
  await write("article-status.json",{...status,revision:3,generation:1,stage:"paused"});
  await now();assert.equal((await read("article-fresh-2-2.json")).scope,"fresh");
  await assert.rejects(read("article-retry-3-0-fresh-1.json"));
  article.revision++;await write("article.json",article);await desk.poll();
  const approve = buttons(2)[0];
  await click(approve.replace("art:ok:", "art:view:"));
  assert.equal(sent.length,4);
  assert.equal(sent[3].chat_id,owner);
  assert.ok(!sent[3].protect_content, "The owner can forward a reopened preview");
  assert.ok(JSON.parse(sent[3].rich_message).html.includes("</b></p>\n"+opening));
  assert.deepEqual(buttons(3),buttons(2));
  // Ready article: menu previews, now rejects, stale approvals cannot publish.
  await menu();assert.ok(JSON.stringify(replies.at(-1).extra).includes("art:view:"));
  await nowHandler({...context(992),callbackQuery:{}});
  await assert.rejects(read("decision-3.json"));
  await Promise.all([now(),now()]);
  assert.equal((await read("decision-3.json")).scope,"fresh");
  assert.equal((await read("decision-3.json")).hash,(await loadVersion(root,id)).hash);
  await init().poll();await click(approve);
  assert.equal(sent.length,4);
  assert.equal((await read("decision-3.json")).action,"changes");
  article.revision++;article.title="Новая статья для встречи";
  await write("article.json",article);await desk.poll();
  await Promise.all([click(buttons(4)[0]),click(buttons(4)[0])]);
  await now();assert.match(replies.at(-1).text,/уже одобрена/);
  await assert.rejects(read("article-fresh-4-1.json"));
  const decision=await read("decision-4.json");
  assert.equal(decision.action,"approve");
  const url="https://vernatunspeakclub.com/articles/"+article.slug;
  await write("site-4.json",{hash:"wrong",url});await desk.poll();assert.equal(sent.length,5);
  assert.equal(starts,0);
  await write("site-4.json",{id,revision:4,hash:decision.hash,url});await desk.poll();
  assert.doesNotMatch(JSON.parse(sent[5].rich_message).html,/commons\.wikimedia\.org|Иллюстрация/);
  assert.ok(JSON.parse(sent[5].rich_message).html.startsWith("<h1>Новая статья для встречи</h1>"));
  assert.equal(sent[5].chat_id,"@mosarmclub");assert.equal(sent[5].reply_markup,undefined);
  assert.equal((await read("telegram-4.json")).url,"https://t.me/mosarmclub/6");
  await init().poll();assert.equal(sent.length,6);
  assert.equal(starts,1);
  const source=await vocabularySource(root,next);
  assert.ok(source?.announceText.includes("Вопрос 7?") && !source.announceText.includes("PRIVATE"));
  // Private editorial feedback, exact version, single decision and direct channel delivery.
  const pending=async(revision:number,textOnly=false)=>{
    const notes={remarks:textOnly?[]:["Проверить <дату> & цитату"],issues:["facts"]};
    const notesHash=digest(Buffer.from(JSON.stringify(notes)));
    await write("notes-"+revision+".json",notes);
    await write("article.json",{...article,revision,ownerChoice:true,notesHash,editorAccepted:false,
      reviewedByEditor:!textOnly,languageChecked:false,topicChecked:false,
      blocks:textOnly?article.blocks.filter(b=>b.type!=="image"):article.blocks});
    const n=sent.length;
    await desk.poll();await init().poll();
    assert.equal(sent.length,n+1);
    assert.equal(sent[n].chat_id,owner);
    assert.deepEqual(sent[n].reply_markup.inline_keyboard[0].map((b:any)=>b.text),["Продолжить","Замечания","Апрув"]);
    const html=textOnly?sent[n].rich_message.html:JSON.parse(sent[n].rich_message).html;
    assert.match(html,textOnly?/Иллюстрации пока нет/:/Проверить &lt;дату&gt; &amp; цитату/);
    return buttons(n);
  };
  const [go,,staleApprove]=await pending(5);
  await click(go,993);await assert.rejects(read("decision-5.json"));
  await click(go);await click(staleApprove);
  const resume=await read("decision-5.json");
  assert.equal(resume.scope,"editor");assert.equal(resume.comment,undefined);
  const [,rev]=await pending(6,true);
  await click(rev);
  await receive({...context(),message:{reply_to_message:{message_id:100+replies.length},text:"Только заголовок"}});
  const ownerChange=await read("decision-6.json");
  assert.equal(ownerChange.scope,"owner");assert.equal(ownerChange.comment,"Только заголовок");
  const [,,approveShown]=await pending(7);
  const before=sent.length;
  await click(staleApprove);await click(approveShown,999);await assert.rejects(read("decision-7.json"));
  await Promise.all([click(approveShown),click(approveShown)]);await init().poll();
  assert.equal(sent.length,before+1);
  assert.equal(sent[before].chat_id,"@mosarmclub");
  assert.equal(sent[before].reply_markup,undefined);
  assert.equal(JSON.parse(sent[before].rich_message).html,(await renderArticle(await loadVersion(root,id))).html);
  assert.equal((await read("decision-7.json")).scope,"asShown");
  assert.equal((await read("telegram-7.json")).hash,(await loadVersion(root,id)).hash);
  meeting.topicTitle="Другая тема";
  assert.equal(await vocabularySource(root,next),null);
  await fs.writeFile(path.join(dir,"media","image.jpg"),"changed");
  await assert.rejects(renderArticle(await loadVersion(root,id)),/Media changed/);
  console.log("OK dry run · full restart vs image-only, owner-only native interleaved photo, voice, text, stale callbacks, decision + site hash, one channel receipt after restart, changed media blocked. Offline only.");
}finally{await fs.rm(root,{recursive:true,force:true});}
