import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash, createHmac, randomUUID } from 'node:crypto';

const headers=['Дата','Время','Тип мероприятия','Описание','Название','Место','Ссылка','Статус','Изображение','_ID','Чужая колонка'];
const id='event-existing';
let values=[['Служебная строка'],headers,['2026-12-01','20:00–22:00','Разговорный клуб','Исходное описание','Встреча друзей','Москва','','Опубликовано','',id,'Не менять']];
let formulas=values.map(row=>Array(Math.max(11,row.length)).fill(''));
let failure=null,afterWriteFailure=null,writes=0;
const clone=x=>JSON.parse(JSON.stringify(x));
const range=(row,column,height=1,width=1)=>({
  getValues:()=>Array.from({length:height},(_,r)=>Array.from({length:width},(_,c)=>values[row-1+r]?.[column-1+c]??'')),
  getDisplayValues:()=>Array.from({length:height},(_,r)=>Array.from({length:width},(_,c)=>String(values[row-1+r]?.[column-1+c]??''))),
  getFormulas:()=>Array.from({length:height},(_,r)=>Array.from({length:width},(_,c)=>formulas[row-1+r]?.[column-1+c]??'')),
  getValue:()=>values[row-1]?.[column-1]??'',
  setValue:value=>{ writes++; if(failure?.(row,column,writes))throw Error('injected'); values[row-1]??=[];values[row-1][column-1]=value;if(afterWriteFailure?.(row,column,writes))throw Error('injected after commit');return null; },
});
let requestedTabs=[];
const sheet={getName:()=> 'Расписание',getSheetId:()=>711315998,getLastRow:()=>values.length,getLastColumn:()=>11,getRange:range,getMaxRows:()=>2000,insertRowsAfter:()=>{throw Error('fixture overflow');}};
const propertyData=new Map([['VERNATUN_TOPICS_WRITE_SECRET','x'.repeat(40)]]);
const properties={getProperty:key=>propertyData.get(key)??null,setProperty:(key,value)=>propertyData.set(key,value),getKeys:()=>[...propertyData.keys()],deleteProperty:key=>propertyData.delete(key)};
const cache=new Map();
const context=vm.createContext({ console,Date,JSON,Math,Number,Object,Array,String,Error,RegExp,
  Utilities:{DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'},computeDigest:(_algorithm,value)=>[...createHash('sha256').update(value).digest()],computeHmacSha256Signature:(value,secret)=>[...createHmac('sha256',secret).update(value).digest()],formatDate:(date,_tz,format)=>{const iso=date.toISOString();return format==='HH:mm'?iso.slice(11,16):iso.slice(0,10);}},
  SpreadsheetApp:{openById:spreadsheetId=>{assert.equal(spreadsheetId,'1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls');return {getSheetById:sheetId=>{assert.equal(sheetId,711315998);requestedTabs.push('Расписание');return sheet;},getSheetByName:name=>{throw Error('Never resolve mutable tab names: '+name);}};},flush:()=>{}},
  PropertiesService:{getScriptProperties:()=>properties},
  LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock:()=>{}})},
  CacheService:{getScriptCache:()=>({get:key=>cache.get(key),put:(key,value)=>cache.set(key,value)})},
  ContentService:{MimeType:{JSON:'json'},createTextOutput:body=>({body,setMimeType(){return this;}})},
});
if (process.env.VERNATUN_APPS_SCRIPT_BUNDLE === '1') {
  const bundle=fs.readFileSync(new URL('./Code.gs',import.meta.url),'utf8');
  assert.equal((bundle.match(/function doGet\(/g)||[]).length,1);
  assert.equal((bundle.match(/function doPost\(/g)||[]).length,1);
  vm.runInContext(bundle,context);
} else {
  vm.runInContext(fs.readFileSync(new URL('./events-writer.gs',import.meta.url),'utf8'),context);
  vm.runInContext(fs.readFileSync(new URL('./topics-writer.gs',import.meta.url),'utf8'),context);
}
const call=request=>context.veventsRoute_(request);
const read=()=>call({action:'events_read'});
const apply=operations=>({action:'events_apply',operationId:randomUUID(),baseRevision:read().revision,operations});
const signed=request=>{const payload=JSON.stringify(request),timestamp=Date.now(),requestId=randomUUID();return {postData:{contents:JSON.stringify({version:1,timestamp,requestId,payload,signature:createHmac('sha256','x'.repeat(40)).update(`${timestamp}\n${requestId}\n${payload}`).digest('hex')})}};};
assert.equal(read().events[0].kind,'talk');
assert.equal(read().events[0].endTime,'22:00');
const before=clone(values);
assert.equal(JSON.parse(context.doPost(signed({action:'events_read'})).body).ok,true);
assert(requestedTabs.every(name=>name==='Расписание'),'EVENTS routes never access first tab');
const forged=signed({action:'events_read'});forged.postData.contents=forged.postData.contents.replace(/"signature":"[^"]+"/,'"signature":"'+'0'.repeat(64)+'"');
assert.equal(JSON.parse(context.doPost(forged).body).error,'unauthorized');
assert.deepEqual(values,before,'read and failed auth do not mutate');
const update=apply([{action:'update',id,changes:{title:'Обновлённая встреча',description:'Новое описание'}}]);
const result=call(update);assert.equal(result.ok,true);assert.equal(values[2][4],'Обновлённая встреча');assert.equal(values[2][10],'Не менять');assert.equal(values[2][1],'20:00–22:00');
const writesBefore=writes;assert.equal(call(update).revision,result.revision);assert.equal(writes,writesBefore,'replay is idempotent');
assert.throws(()=>call({...update,operations:[{action:'cancel',id}]}),/conflict/);
assert.throws(()=>call({...apply([{action:'cancel',id}]),baseRevision:'0'.repeat(64)}),/conflict/);
const state=clone(values);
for(const title of ['=IMPORTXML("bad")',' +formula','\n@bad',' -bad','\u0000=bad'])assert.throws(()=>call(apply([{action:'update',id,changes:{title}}])),/invalid_request/);
assert.throws(()=>call(apply([{action:'update',id,changes:{title:'Пока корректно'}},{action:'update',id:'missing',changes:{title:'Неизвестно'}}])),/conflict/);
assert.deepEqual(values,state,'entire batch validates before writing');
formulas[2][4]='=SOMEFORMULA()';assert.throws(()=>call(apply([{action:'update',id,changes:{title:'Нельзя перезаписать формулу'}}])),/conflict/);formulas[2][4]='';
assert.throws(()=>call(apply([{action:'update',id,changes:{date:'2026-02-30'}}])),/invalid_request/);
assert.throws(()=>call(apply([{action:'update',id,changes:{endTime:'19:00'}}])),/invalid_request/);
assert.throws(()=>call(apply([{action:'update',id,changes:{sheet:'Темы встреч'}}])),/invalid_request/);
assert.throws(()=>context.veventsValidateEvent_({...read().events[0],id:'_leading'},true),/invalid_request/);
assert.throws(()=>context.veventsValidateEvent_({...read().events[0],id:'a'.repeat(81)},true),/invalid_request/);
context.veventsValidateEvent_({...read().events[0],id:'a'.repeat(80),url:'https://example.org/'+ 'a'.repeat(1480)},true);
assert.throws(()=>context.veventsValidateEvent_({...read().events[0],url:'https://user:secret@example.org/'},true),/invalid_request/);
let injected=false;failure=(_row,column)=>{if(column===5&&!injected){injected=true;return true;}return false;};
assert.throws(()=>call(apply([{action:'update',id,changes:{description:'Временное',title:'Сбой записи'}}])),/write_failed_restored/);failure=null;
assert.deepEqual(values,state,'partial write restored exact previous cells');
let committedThenThrew=false;afterWriteFailure=(_row,column)=>{if(column===5&&!committedThenThrew){committedThenThrew=true;return true;}return false;};
assert.throws(()=>call(apply([{action:'update',id,changes:{description:'Успевшая записаться правка',title:'Коммит с сетевой ошибкой'}}])),/write_failed_restored/);afterWriteFailure=null;
assert.deepEqual(values,state,'a cell committed before throwing is included in rollback and fully restored');
const add={id:randomUUID(),date:'2026-12-03',startTime:'18:00',kind:'tablegames',title:'Настольные игры',description:'Играем вместе',location:'Москва',url:'https://example.org/event',image:'',status:'Черновик',timezone:'Europe/Moscow'};
call(apply([{action:'add',event:add}]));assert.equal(read().events.length,2);assert.equal(read().events[1].id,add.id);
call(apply([{action:'cancel',id:add.id}]));assert.equal(read().events[1].status,'Отменено');assert.equal(read().events.length,2,'cancel does not delete rows');
const oldRevision=read().revision;values[2][10]='Чужая правка';assert.notEqual(read().revision,oldRevision,'revision covers unknown columns');
for(let i=0;i<55;i++)call(apply([{action:'update',id,changes:{title:'Проверка журнала '+i}}]));
assert.equal([...propertyData.keys()].filter(key=>key.startsWith('VEVENTS_OP_')).length,50,'persistent idempotency ledger is bounded');
const replayed=signed({action:'events_read'}), expired=JSON.parse(replayed.postData.contents);
expired.timestamp-=600000;expired.signature=createHmac('sha256','x'.repeat(40)).update(`${expired.timestamp}\n${expired.requestId}\n${expired.payload}`).digest('hex');replayed.postData.contents=JSON.stringify(expired);
assert.equal(JSON.parse(context.doPost(replayed).body).error,'unauthorized','expired correctly signed request still denied');
console.log('PASS EVENTS writer: HMAC isolation, fixed tab, ID/CAS, persistent idempotency, batch prevalidation, formula/date guards, rollback, unknown-column preservation, add/update/cancel');
