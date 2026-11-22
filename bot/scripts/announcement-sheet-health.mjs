#!/usr/bin/env node
/** Read-only single-GET health probe. Never imports index.ts, generates or publishes. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { fetchAnnouncementFromSheet } from '../dist/modules/preflightPoster/fetchAnnouncementSheet.js';

export async function checkAnnouncementSheetHealth(url, options={}) {
  const checkedAt=(options.now||(()=>new Date()))().toISOString();
  let result;
  try {result=await (options.fetchMeeting||fetchAnnouncementFromSheet)(url,{maxAttempts:1});}
  catch {return {version:1,checkedAt,ok:false,status:'attention',reason:'check_failed'};}
  if(result.ok) return {version:1,checkedAt,ok:true,status:'ready',event:{date:result.event.date,time:result.event.time,topic:result.event.topic,placeFilled:!!result.event.place}};
  // Replace the whole record on every check; a failed probe never retains a previous topic.
  return {version:1,checkedAt,ok:false,status:'attention',reason:result.reason,
    ...(result.missingFields?{missingFields:result.missingFields}: {})};
}

export async function writeAnnouncementSheetHealth(record,directory='/var/lib/vernatun-bot-sheet-health') {
  await fs.mkdir(directory,{recursive:true,mode:0o750});
  const temporary=path.join(directory,`.status-${randomUUID()}.tmp`);
  try {await fs.writeFile(temporary,JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});await fs.rename(temporary,path.join(directory,'status.json'));}
  finally {await fs.rm(temporary,{force:true});}
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const {config}=await import('dotenv');
    const {DEFAULT_ANNOUNCE_SHEET_WEB_APP_URL}=await import('../dist/modules/preflightPoster/fetchAnnouncementSheet.js');
    config({path:path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../.env')});
    const url=process.env.ANNOUNCE_SHEET_WEB_APP_URL?.trim()||DEFAULT_ANNOUNCE_SHEET_WEB_APP_URL;
    const record=await checkAnnouncementSheetHealth(url);
    await writeAnnouncementSheetHealth(record);
    console.log('ANNOUNCEMENT_SHEET_HEALTH',JSON.stringify({checkedAt:record.checkedAt,status:record.status,...(!record.ok?{reason:record.reason,missingFields:record.missingFields}: {})}));
    process.exitCode=record.ok?0:['missing_fields','not_found','stale_event'].includes(record.reason)?2:1;
  } catch {
    await writeAnnouncementSheetHealth({version:1,checkedAt:new Date().toISOString(),ok:false,status:'attention',reason:'check_failed'}).catch(()=>{});
    console.error('ANNOUNCEMENT_SHEET_HEALTH check_failed');process.exitCode=1;
  }
}
