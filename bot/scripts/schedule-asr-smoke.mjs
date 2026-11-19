#!/usr/bin/env node
// One bounded real STT request, using a public licensed fixture. No Telegram message or Sheet write.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { config } from 'dotenv';
import { transcribeScheduleVoice } from '../dist/modules/schedule/voice.js';

config({path:process.env.SCHEDULE_SMOKE_ENV||'../.env'});
const source='https://upload.wikimedia.org/wikipedia/commons/0/00/Ru-%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82.ogg';
const attribution={author:'Shtooka Project',title:'Ru-привет.ogg',source:'https://commons.wikimedia.org/wiki/File:Ru-привет.ogg',license:'CC BY 2.0 FR',licenseUrl:'https://creativecommons.org/licenses/by/2.0/fr/'};
const output=process.env.SCHEDULE_ASR_EVIDENCE_DIR;
assert(output && path.isAbsolute(output),'Set an absolute evidence directory');
const work=await fs.mkdtemp(path.join(os.tmpdir(),'vernatun-schedule-asr-'));
try {
  const response=await fetch(source,{headers:{'User-Agent':'VernatunScheduleIntegrationTest/1.0'},signal:AbortSignal.timeout(30000)});
  assert(response.ok,'Cannot retrieve public STT fixture');
  const original=Buffer.from(await response.arrayBuffer());
  assert(original.length>16 && original.length<512000 && original.toString('ascii',0,4)==='OggS','Unexpected fixture');
  const before=path.join(work,'source.ogg'),after=path.join(work,'telegram-opus.ogg');
  await fs.writeFile(before,original);
  const converted=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-i',before,'-c:a','libopus','-b:a','24000',after],{encoding:'utf8',timeout:15000});
  assert.equal(converted.status,0,'ffmpeg must create the actual Telegram Ogg/Opus format');
  const audio=await fs.readFile(after);
  const keys={polzaApiKey:process.env.POLZA_API_KEY||'',openaiApiKey:process.env.OPENAI_API_KEY||''};
  const transcript=await transcribeScheduleVoice(
    {getFileLink:async()=>new URL('https://api.telegram.org/file/botCONTROLLED_TEST/voice/fixture.ogg')},
    {file_id:'public-stt-fixture',duration:2,file_size:audio.length,mime_type:'audio/ogg'},keys,null,
    {language:'ru',download:async()=>({ok:true,headers:{get:()=>String(audio.length)},body:(async function*(){yield audio;})()})},
  );
  assert(/привет/iu.test(transcript),'The controlled Russian speech was not recognized');
  await fs.mkdir(output,{recursive:true});
  await fs.writeFile(path.join(output,'schedule-asr-smoke.json'),JSON.stringify({ok:true,transcript,language:'ru',format:'ogg/opus',provider:keys.polzaApiKey?'Polza':'OpenAI',realProviderRequest:true,telegramDownloadMocked:true,telegramSent:false,sheetWrites:0,attribution},null,2));
  console.log('SCHEDULE_REAL_RUSSIAN_OGG_ASR_OK',JSON.stringify({transcript,format:'ogg/opus',provider:keys.polzaApiKey?'Polza':'OpenAI',sheetWrites:0,telegramSent:false}));
} finally {await fs.rm(work,{recursive:true,force:true});}
