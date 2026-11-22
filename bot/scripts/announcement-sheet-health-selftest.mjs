import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {checkAnnouncementSheetHealth,writeAnnouncementSheetHealth} from './announcement-sheet-health.mjs';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vernatun-sheet-health-test-'));
try {
  let calls=0;
  const ready=await checkAnnouncementSheetHealth('secret-url',{fetchMeeting:async(url,options)=>{calls++;assert.equal(url,'secret-url');assert.deepEqual(options,{maxAttempts:1});return{ok:true,event:{date:'24.11.26',time:'20:00',topic:'Успех без выгорания',place:'Заполнено'},brief:'unused'};},now:()=>new Date('2026-11-22T12:00:00Z')});
  assert.equal(calls,1);assert.equal(ready.event.topic,'Успех без выгорания');await writeAnnouncementSheetHealth(ready,dir);
  const missing=await checkAnnouncementSheetHealth('secret-url',{fetchMeeting:async()=>({ok:false,reason:'missing_fields',missingFields:['place'],detail:'secret-url'})});
  await writeAnnouncementSheetHealth(missing,dir);
  const stored=JSON.parse(await fs.readFile(path.join(dir,'status.json'),'utf8'));
  assert.deepEqual(stored.missingFields,['place']);assert(!('event'in stored));assert(!JSON.stringify(stored).includes('secret-url'));
  assert.equal((await fs.stat(path.join(dir,'status.json'))).mode&0o777,0o600);
  const unexpected=await checkAnnouncementSheetHealth('secret-url',{fetchMeeting:async()=>{throw Error('secret-url');}});
  await writeAnnouncementSheetHealth(unexpected,dir);assert.equal(unexpected.reason,'check_failed');assert(!JSON.stringify(unexpected).includes('secret-url'));
  const service=await fs.readFile(new URL('./systemd/vernatun-announcement-sheet-health.service',import.meta.url),'utf8');
  const timer=await fs.readFile(new URL('./systemd/vernatun-announcement-sheet-health.timer',import.meta.url),'utf8');
  assert(service.includes('Type=oneshot'));assert(service.includes('Restart=no'));assert(service.includes('TimeoutStartSec=60'));assert(!service.includes('index.js'));
  assert(timer.includes('OnActiveSec=5min'));assert(timer.includes('OnUnitInactiveSec=5min'));assert(!/Exec|restart|OnBootSec=/i.test(timer));
  console.log('PASS sheet health: one GET, safe replacement/no stale topic, private state, five-minute timer and no bot restart');
} finally {await fs.rm(dir,{recursive:true,force:true});}
