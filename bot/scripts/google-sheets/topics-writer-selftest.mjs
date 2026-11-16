import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

const source = fs.readFileSync(new URL('./topics-writer.gs', import.meta.url), 'utf8');
const secret = 'offline-test-secret-'.repeat(3);
const rawNote = '  Запись: *не менять*\r\n---\r\n  Условия  \n';
const matrix = [ ['Данные встречи для анонса'], ['Дата','Время','Место','Тема','Примечание','Статус'], ['27.10.26','20-00','Циферблат','Богатство и совесть','keep note','1'], ['', '', '', '', '', ''], ['17.11.26','20:00','Циферблат','Свобода быть собой','keep future',''], ['', '', '', '', '', ''] ];
const formulas = new Map([['6:4', '=IF(TRUE,"","")']]);
let writes = 0, opens = 0, locks = 0;
const cached = new Map();
const sheet = {
 getLastRow: () => matrix.length, getMaxRows: () => 1000,
 getRange: (r,c,h=1,w=1) => ({
  getValues: () => Array.from({length:h},(_,i)=>Array.from({length:w},(_,j)=>matrix[r+i-1]?.[c+j-1]??'')),
  getDisplayValues: () => Array.from({length:h},(_,i)=>Array.from({length:w},(_,j)=>String(matrix[r+i-1]?.[c+j-1]??''))),
  getFormulas: () => Array.from({length:h},(_,i)=>Array.from({length:w},(_,j)=>formulas.get(`${r+i}:${c+j}`)??'')),
  setValues: values => { writes++; for(let i=0;i<h;i++){matrix[r+i-1]??=[];for(let j=0;j<w;j++){matrix[r+i-1][c+j-1]=values[i][j];formulas.delete(`${r+i}:${c+j}`);}} },
  setValue: value => { writes++; matrix[r-1][c-1]=value;formulas.delete(`${r}:${c}`); },
 }),
};
const context = vm.createContext({
 PropertiesService: {getScriptProperties:()=>({getProperty:()=>secret})},
 Utilities: {Charset:{UTF_8:'utf8'},computeHmacSha256Signature:(message,key)=>[...createHmac('sha256',key).update(message).digest()],
  formatDate:(date,zone,format)=>{assert.equal(zone,'Europe/Moscow');assert.equal(format,'dd.MM.yy');return new Intl.DateTimeFormat('ru-RU',{timeZone:zone,day:'2-digit',month:'2-digit',year:'2-digit'}).format(date)}},
 LockService: {getScriptLock:()=>({tryLock:()=>{locks++;return true},releaseLock:()=>{locks--}})},
 CacheService:{getScriptCache:()=>({get:k=>cached.get(k),put:(k,v)=>cached.set(k,v)})},
 SpreadsheetApp:{openById:id=>{opens++;assert.equal(id,'1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls');return {getSheetByName:name=>{assert.equal(name,'Темы встреч');return sheet}}},flush:()=>{}},
 ContentService:{MimeType:{JSON:'json'},createTextOutput:value=>({setMimeType:()=>JSON.parse(value)})},
});
vm.runInContext(source,context);
let sequence = 0;
const envelope = data => {
 const payload=JSON.stringify(data),timestamp=Date.now(),requestId=`12345678-1234-4234-9234-${String(++sequence).padStart(12,'0')}`;
 return {version:1,timestamp,requestId,payload,signature:createHmac('sha256',secret).update(`${timestamp}\n${requestId}\n${payload}`).digest('hex')};
};
const call = e => JSON.parse(JSON.stringify(context.doPost({postData:{contents:JSON.stringify(e)}})));
const before = JSON.stringify(matrix);
const bad = envelope({action:'fill_empty_rows',rows:[]});bad.signature='0'.repeat(64);
assert.equal(call(bad).error,'unauthorized');assert.equal(opens,0);assert.equal(writes,0);
const stale=envelope({action:'fill_empty_rows',rows:[]});stale.timestamp-=400000;
assert.equal(call(stale).error,'unauthorized');assert.equal(opens,0);
const fill=envelope({action:'fill_empty_rows',rows:[
 {date:'27.10.26',time:'20:00',place:'do not replace',topic:'Кому нужна честность'},
 {date:'10.11.26',time:'20:00',place:'Циферблат',topic:'Цена чужого одобрения',note:rawNote},
 {date:'14.11.26',time:'15:00',place:'',topic:'Право на ошибку'},
]});
const filled=call(fill);assert.equal(filled.ok,true);assert.deepEqual(filled.skipped,['27.10.26']);assert.equal(filled.written.length,2);
assert.deepEqual(matrix[2],JSON.parse(before)[2]);assert.deepEqual(matrix[4],JSON.parse(before)[4]);
assert.equal(matrix[3][3],'Цена чужого одобрения');assert.equal(matrix[6][2],'');assert.equal(matrix[6][5],'');
assert.equal(matrix[3][4],rawNote);
assert.deepEqual(filled.written.map(item=>item.row),[4,7]);
assert.deepEqual(matrix[5],['','','','','','']);
assert.equal(formulas.get('6:4'),'=IF(TRUE,"","")');
const writesAfterFill=writes;assert.deepEqual(call(fill),filled);assert.equal(writes,writesAfterFill);
const badTopic=envelope({action:'replace_topic',date:'10.11.26',expectedOldTopic:'Wrong old topic',topic:'Границы личной свободы'});
assert.equal(call(badTopic).error,'conflict');assert.equal(writes,writesAfterFill);
const change=call(envelope({action:'replace_topic',date:'10.11.26',expectedOldTopic:'Цена чужого одобрения',topic:'Границы личной свободы'}));
assert.equal(change.ok,true);assert.equal(matrix[3][3],'Границы личной свободы');assert.equal(matrix[3][0],'10.11.26');
const snapshot=JSON.stringify(matrix);
const invalid=call(envelope({action:'fill_empty_rows',rows:[{date:'31.11.26',time:'20:00',place:'',topic:'Право на ошибку'}]}));
assert.equal(invalid.error,'invalid_request');assert.equal(JSON.stringify(matrix),snapshot);
const duplicateDates=call(envelope({action:'fill_empty_rows',rows:[
 {date:'21.11.26',time:'15:00',place:'',topic:'Право на ошибку'},
 {date:' 21.11.26 ',time:'15:00',place:'',topic:'Границы личной свободы'},
]}));
assert.equal(duplicateDates.error,'invalid_request');assert.equal(JSON.stringify(matrix),snapshot);
matrix.push([new Date(Date.UTC(2026,10,24,12)), '20:00', 'Циферблат', 'Нужно ли прощать', 'native date note', '']);
const nativeSkip=call(envelope({action:'fill_empty_rows',rows:[{date:'24.11.26',time:'20:00',place:'',topic:'Право на ошибку'}]}));
assert.equal(nativeSkip.ok,true);assert.deepEqual(nativeSkip.skipped,['24.11.26']);assert.equal(nativeSkip.written.length,0);
assert.equal(matrix.at(-1)[3],'Нужно ли прощать');assert.equal(matrix.at(-1)[4],'native date note');
const contextResult=call(envelope({action:'read_context'}));
assert.equal(contextResult.ok,true);
assert.ok(contextResult.rows.some(row=>row.date==='2026-11-24'&&row.topic==='Нужно ли прощать'));
assert.deepEqual(Object.keys(contextResult.rows[0]).sort(),['date','note','place','rowNumber','time','topic']);
assert.equal(contextResult.rows.find(row=>row.date==='2026-11-10').note,rawNote);
assert.equal(contextResult.rows.find(row=>row.date==='2026-11-24').note,'native date note');
assert.ok(contextResult.rows.every(row=>!Object.hasOwn(row,'status')));
assert.equal(locks,0);
console.log('OK topics-writer-selftest: HMAC/timestamp before access, fixed target, empty-row fill only, empty-valued formulas preserved, dates preserved, replay idempotence, compare-and-set topic edit, invalid-date rejection, status/note preservation');
