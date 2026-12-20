/** Independent legitimate-open-prefix regression; fixtures are not model review evidence. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseDiscussionResponse } from "./announce-subscription-worker.mjs";
import { parseMeetingDiscussion, DISCUSSION_FORMAT } from "../src/modules/preflightPoster/meetingDiscussion.js";

globalThis.fetch=(()=>{throw new Error("Network forbidden in parser regression");})as typeof fetch;
const topic="Комфорт против развития";
// Exact20pairs from the genuine failed candidate; this is still a pre-review artifact.
const questions=[{"ru":"Какую привычку тебе хочется сохранить при любых переменах?","hy":"Ի՞նչ սովորություն ես ուզում պահպանել ցանկացած փոփոխության դեպքում։"},{"ru":"Что тебе хочется изменить в привычном распорядке дня?","hy":"Ի՞նչ ես ուզում փոխել օրվադ սովորական ընթացքի մեջ։"},{"ru":"Какое новое занятие оказалось для тебя неожиданно приятным?","hy":"Ո՞ր նոր զբաղմունքը քեզ համար անսպասելիորեն հաճելի եղավ։"},{"ru":"Какие новые занятия ты откладываешь на потом?","hy":"Ի՞նչ նոր զբաղմունքներ ես հետաձգում։"},{"ru":"Что тебе нравится в знакомых, простых делах?","hy":"Ի՞նչն է քեզ դուր գալիս ծանոթ, պարզ գործերում։"},{"ru":"Как ты чувствуешь себя среди более опытных людей?","hy":"Ինչպե՞ս ես քեզ զգում ավելի փորձառու մարդկանց շրջապատում։"},{"ru":"Какие ошибки тебе трудно прощать себе при обучении?","hy":"Սովորելիս ո՞ր սխալներն է քեզ համար դժվար ներել ինքդ քեզ։"},{"ru":"Какой темп обучения тебе больше всего подходит?","hy":"Սովորելու ո՞ր տեմպն է քեզ ամենից շատ համապատասխանում։"},{"ru":"Как ты замечаешь, что пора отдохнуть от учёбы?","hy":"Ինչպե՞ս ես նկատում, որ սովորելուց հանգստանալու ժամանակն է։"},{"ru":"Как ты выбираешь между знакомым способом и новым?","hy":"Ինչպե՞ս ես ընտրում ծանոթ և նոր ձևերի միջև։"},{"ru":"Каким результатом своих стараний ты особенно гордишься?","hy":"Քո ջանքերի ո՞ր արդյունքով ես հատկապես հպարտանում։"},{"ru":"Что тебе хотелось бы попробовать без оценки результата?","hy":"Ի՞նչ կուզեիր փորձել՝ առանց արդյունքը գնահատելու։"},{"ru":"Какие замечания о твоих попытках тебе неприятны?","hy":"Քո փորձերի մասին ի՞նչ դիտողություններ են քեզ տհաճ։"},{"ru":"На какое обучение тебе не жалко денег?","hy":"Ի՞նչ սովորելու համար փող չես խնայում։"},{"ru":"Какие домашние удобства тебе нужны для учёбы?","hy":"Տանը ի՞նչ հարմարություններ են քեզ պետք սովորելու համար։"},{"ru":"Как ты относишься к усталости после непривычной нагрузки?","hy":"Ինչպե՞ս ես վերաբերվում անսովոր ծանրաբեռնվածությունից հետո զգացած հոգնածությանը։"},{"ru":"Как ты решаешь, что сложное занятие пора бросить?","hy":"Ինչպե՞ս ես որոշում, որ ժամանակն է թողնելու դժվար զբաղմունքը։"},{"ru":"Что тебе скучно делать после долгой практики?","hy":"Երկար ժամանակ վարժվելուց հետո ի՞նչ անելն է քեզ ձանձրացնում։"},{"ru":"Чему тебе хочется научиться ради повседневного удобства?","hy":"Ի՞նչ ես ուզում սովորել առօրյադ ավելի հարմար դարձնելու համար։"},{"ru":"Когда тебе было приятно вернуться к привычному после нового?","hy":"Ե՞րբ է քեզ հաճելի եղել նորից հետո վերադառնալ սովորականին։"}];
const candidate={status:"discussed",format:DISCUSSION_FORMAT,topic,questions,checks:{open_ended:true,medium_difficulty:true,varied_positions:true,topic_specific:true,no_politics_religion_history:true,faithful_armenian_translation:true}};
const jsonl=(value:unknown)=>JSON.stringify({type:"thread.started",thread_id:"97777777-7777-4777-8777-777777777777"})+"\n"+JSON.stringify({type:"item.completed",item:{type:"agent_message",text:JSON.stringify(value)}});
const reviewed=(pairs:typeof questions)=>({format:DISCUSSION_FORMAT,topic,questions:pairs,answerReview:{version:1,status:"passed",reviewerThreadId:"98888888-8888-4888-8888-888888888888",checkedPairs:190,repairRounds:0,questionSha256:createHash("sha256").update(JSON.stringify(pairs)).digest("hex")}});
let workerAccepted=false;
try{workerAccepted=parseDiscussionResponse(jsonl(candidate),topic).questions[18].ru===questions[18].ru;}catch{/* Captured as explicit assertion below, never a pass. */}
const tsAccepted=parseMeetingDiscussion(reviewed(questions),topic)?.questions[18].ru===questions[18].ru;
assert.deepEqual({workerAccepted,tsAccepted},{workerAccepted:true,tsAccepted:true},"Both current parsers must accept standalone Чему as a legitimate open question");
const additionalPrefixes=[
  {ru:"После какого события ты изменил свои планы?",hy:"Ո՞ր դեպքից հետո փոխեցիր ծրագրերդ։"},
  {ru:"Ради чего ты готов вставать раньше?",hy:"Ինչի՞ համար ես պատրաստ ավելի շուտ արթնանալ։"},
  {ru:"С чьей помощью ты решился на перемены?",hy:"Ո՞ւմ օգնությամբ որոշեցիր փոփոխություն անել։"},
  {ru:"Куда тебе хочется поехать ради новых впечатлений?",hy:"Ո՞ւր ես ուզում գնալ նոր տպավորությունների համար։"},
  {ru:"Откуда ты узнаёшь о занятиях для отдыха?",hy:"Որտեղի՞ց ես իմանում հանգստի զբաղմունքների մասին։"},
  {ru:"Отчего тебе хочется менять привычный распорядок?",hy:"Ինչի՞ց է, որ ուզում ես փոխել սովորական առօրյադ։"},
];
const admitted=additionalPrefixes.map(replacement=>{
  const pairs=questions.map((pair,i)=>i===18?replacement:pair);
  let worker=false;try{worker=Boolean(parseDiscussionResponse(jsonl({...candidate,questions:pairs}),topic));}catch{/* Explicit outcome asserted below. */}
  return{prefix:replacement.ru.split(" ")[0],worker,typed:Boolean(parseMeetingDiscussion(reviewed(pairs),topic))};
});
assert.deepEqual(admitted,additionalPrefixes.map(pair=>({prefix:pair.ru.split(" ")[0],worker:true,typed:true})),"Approved open-prefix family must be admitted consistently by both parsers");
for(const replacement of [
  {ru:"Чему ты хочешь научиться в ближайшее время?",hy:"Ի՞նչ ես ուզում սովորել առաջիկայում։"},
  {ru:"Чем тебе нравится заниматься после работы?",hy:"Ինչո՞վ ես սիրում զբաղվել աշխատանքից հետո։"},
  {ru:"Чего тебе не хватает для удобной жизни?",hy:"Ի՞նչն է քեզ պակասում հարմարավետ կյանքի համար։"},
]){
  const pairs=questions.map((pair,i)=>i===18?replacement:pair);
  assert.doesNotThrow(()=>parseDiscussionResponse(jsonl({...candidate,questions:pairs}),topic));
  assert.ok(parseMeetingDiscussion(reviewed(pairs),topic));
}
for(const ru of ["Ты любишь привычные занятия больше новых?","Чемуто тебе хочется научиться ради удобства?","Мне хочется учиться ради повседневного удобства?"]){
  const pairs=questions.map((pair,i)=>i===18?{...pair,ru}:pair);
  assert.throws(()=>parseDiscussionResponse(jsonl({...candidate,questions:pairs}),topic),/discussion_unavailable/);
  assert.equal(parseMeetingDiscussion(reviewed(pairs),topic),null,"Reject closed, partial-prefix and declarative text even with a mechanically matching hash");
}
assert.equal(parseMeetingDiscussion({...reviewed(questions),answerReview:undefined},topic),null);
assert.equal(parseMeetingDiscussion({...reviewed(questions),answerReview:{...reviewed(questions).answerReview,checkedPairs:189}},topic),null);
assert.equal(parseMeetingDiscussion({...reviewed(questions),answerReview:{...reviewed(questions).answerReview,questionSha256:"0".repeat(64)}},topic),null);
const duplicates=questions.map((pair,i)=>i===19?questions[18]:pair);
assert.throws(()=>parseDiscussionResponse(jsonl({...candidate,questions:duplicates}),topic),/discussion_unavailable/);
assert.equal(parseMeetingDiscussion(reviewed(duplicates),topic),null);
console.log("OK discussion-question-prefix: genuine failed20candidate now parses withЧему; approvedКуда/Откуда/Отчего cases pass both parsers; closed/partial/declarative forms, duplicates, absent review,190 mismatch and stale hash still rejected; finalreview metadata mechanical, no live acceptance claim");
