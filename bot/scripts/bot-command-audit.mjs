/** Read-only source inventory plus explicitly reviewed offline fixtures, never index.ts. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const out = path.resolve(root,'../memory/waves/W-2026-11-08-organizer-recovery');
await fs.mkdir(out,{recursive:true});
const files=[];
async function walk(dir){for(const entry of await fs.readdir(dir,{withFileTypes:true})){const p=path.join(dir,entry.name);if(entry.isDirectory())await walk(p);else if(p.endsWith('.ts'))files.push(p);}}
await walk(path.join(root,'src'));
const commands=[];let callbackCallsites=0;
for(const file of files){
 const content=await fs.readFile(file,'utf8');
 callbackCallsites+=(content.match(/\b(?:bot|botRef)\.action\s*\(/g)||[]).length;
 const regex=/\b(?:bot|botRef)\.command\s*\(\s*("[^"]+"|'[^']+'|\[[^\]]*\])/g;
 for(const match of content.matchAll(regex)){
  for(const value of match[1].matchAll(/["']([^"']+)["']/g))commands.push({name:value[1],file:path.relative(root,file).replaceAll('\\','/'),line:content.slice(0,match.index).split('\n').length});
 }
}
commands.sort((a,b)=>a.name.localeCompare(b.name)||a.file.localeCompare(b.file));
const tests=[
 'cartel-selftest.ts','private-guest-gate-selftest.ts','normalize-bot-command-selftest.ts',
 'forum-topic-commands-selftest.ts','private-chat-flat-selftest.ts','bot-listen-routing-selftest.ts',
 'broadcast-routing-selftest.ts','announce-publish-targets-selftest.ts','announce-publish-thread-selftest.ts',
 'family-checkin-base-selftest.ts','gamification-selftest.ts','rank-title-sync-selftest.ts','ranks-selftest.ts',
 'karma-reply-selftest.ts','games-selftest.ts','knowledge-selftest.ts','week-words-selftest.ts',
 'invite-menu-flow-selftest.ts','invite-payment-selftest.ts','invite-stats-selection-selftest.ts',
 'broadcaster-selftest.ts','rss-selftest.ts','lesson-announce-attendance-poll-selftest.ts',
 'lesson-announce-publish-slots-selftest.ts','announce-json-parse-selftest.ts',
 'announce-prompt-setup-selftest.ts','telegram-long-caption-selftest.ts','bot-command-audit-selftest.ts',
 'creator-organizer-selftest.ts','new-member-welcome-selftest.ts',
];
const env={...process.env};
for(const key of Object.keys(env))if(/TOKEN|API_KEY|PASSWORD|SECRET|DATABASE_URL|PROXY/i.test(key))delete env[key];
env.BOT_TOKEN='000000:offline';env.DATABASE_URL='postgresql://offline:offline@127.0.0.1:1/offline';env.TEST_CHAT_ID='-1001';
const guard=pathToFileURL(path.join(root,'scripts/bot-command-audit-offline-guard.mjs')).href;
const tsx=pathToFileURL(require.resolve('tsx')).href;
const work=await fs.mkdtemp(path.join(os.tmpdir(),'vernatun-command-audit-'));
const results=[];
for(const test of tests){
 const start=Date.now();
 const result=await new Promise(resolve=>{
  const child=spawn(process.execPath,['--import',guard,'--import',tsx,path.join(root,'scripts',test)],{cwd:work,env,stdio:['ignore','pipe','pipe'],shell:false});
  let output='';
  child.stdout.on('data',d=>{output+=d.toString();});child.stderr.on('data',d=>{output+=d.toString();});
  const timer=setTimeout(()=>child.kill(),60000);
  child.on('error',()=>{clearTimeout(timer);resolve({test,ok:false,error:'Could not start offline fixture'});});
  child.on('close',code=>{clearTimeout(timer);resolve({test,ok:code===0,code,durationMs:Date.now()-start,output:output.replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g,'[redacted]').slice(-4000)});});
 });
 results.push(result);console.log(`${result.ok?'PASS':'FAIL'} ${test}`);
}
const report={scope:'Network-denied offline fixtures; no Telegram transport, live DB or index.ts startup',createdAt:new Date().toISOString(),literalCommands:commands,uniqueLiteralCommands:new Set(commands.map(x=>x.name)).size,callbackCallsites,tests:results,passed:results.filter(x=>x.ok).length,failed:results.filter(x=>!x.ok).length,limitations:['Static command inventory is not proof that every command was executed.','No live generation, publication, rights mutation, guest join or private message delivery was performed.','add-points-parse fixture copies a parser rather than exercising production handler and is excluded.']};
await fs.writeFile(path.join(out,'command-audit-results.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({uniqueLiteralCommands:report.uniqueLiteralCommands,callbackCallsites,passed:report.passed,failed:report.failed}));
if(report.failed)process.exitCode=1;
