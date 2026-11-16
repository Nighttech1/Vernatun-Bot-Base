/** Independent per-file concurrency/reopen audit; fixture contacts only, no network/DB. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { upsertCheckinUser, listCheckinUsers, ensureUsersCsv } from "../src/modules/broadcaster/usersCsv.js";

globalThis.fetch=(()=>{throw new Error("Network forbidden in registration audit");})as typeof fetch;
if(process.argv[2]==="--reopen"){
  const users=await listCheckinUsers();assert.equal(users.length,Number(process.argv[3]));
  const existing=users.find(user=>user.userId===920001)!;assert.ok(existing);
  assert.equal(existing.joinedDate,process.argv[4]);
  assert.equal(await upsertCheckinUser(existing.userId,{firstName:"Changed repeat fixture"}),false);
  assert.deepEqual((await listCheckinUsers()).find(user=>user.userId===existing.userId),existing);
  console.log("OK independent child: same persisted registrations after fresh process, duplicate keeps metadata");
}else{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"vernatun-independent-checkin-"));
  const before=process.env.BROADCASTER_USERS_CSV;const a=path.join(root,"a.csv"),b=path.join(root,"b.csv");
  try{
    process.env.BROADCASTER_USERS_CSV=a;await upsertCheckinUser(920001,{firstName:"Existing fixture"});
    const joined=(await listCheckinUsers())[0]!.joinedDate;
    const first=Array.from({length:30},(_,i)=>upsertCheckinUser(920010+i,{firstName:`A fixture ${i}`}));
    process.env.BROADCASTER_USERS_CSV=b;
    const second=Array.from({length:30},(_,i)=>upsertCheckinUser(930010+i,{firstName:`B fixture ${i}`}));
    await Promise.all([...first,...second]);
    const bRows=await listCheckinUsers();assert.equal(bRows.length,30);assert.ok(bRows.every(user=>user.userId>=930010&&user.userId<930040));
    process.env.BROADCASTER_USERS_CSV=a;const aRows=await listCheckinUsers();assert.equal(aRows.length,31);assert.ok(aRows.every(user=>user.userId<930000));
    const repeats=await Promise.all(Array.from({length:25},()=>upsertCheckinUser(920100,{firstName:"One fixture"})));
    assert.equal(repeats.filter(Boolean).length,1);assert.equal((await listCheckinUsers()).length,32);
    assert.equal((await listCheckinUsers()).find(user=>user.userId===920001)!.joinedDate,joined);
    const raw=await fs.readFile(a,"utf8");const rename=fs.rename;let rejected=false;
    fs.rename=async(from,to)=>{if(String(to)===a&&!rejected){rejected=true;throw Object.assign(new Error("Fixture replacement failed"),{code:"EACCES"});}return rename(from,to);};
    try{await assert.rejects(upsertCheckinUser(920200,{firstName:"Must not be lost"}),{code:"EACCES"});}
    finally{fs.rename=rename;}
    assert.equal(await fs.readFile(a,"utf8"),raw,"Failed replacement must retain the complete last-good audience");
    assert.equal(await upsertCheckinUser(920201,{firstName:"Queue continues"}),true);
    assert.equal((await listCheckinUsers()).length,33,"A failed operation must not poison the following queue");
    const lastGood=await fs.readFile(a,"utf8");await fs.writeFile(a,"unexpected_header\nprivate-fixture\n");
    await assert.rejects(upsertCheckinUser(920300,{firstName:"Cannot silently discard"}));
    assert.equal(await fs.readFile(a,"utf8"),"unexpected_header\nprivate-fixture\n","Malformed existing data must be preserved rather than initialized empty");
    await fs.writeFile(a,lastGood);
    await ensureUsersCsv();
    const child=spawnSync(process.execPath,[path.resolve("node_modules/tsx/dist/cli.mjs"),fileURLToPath(import.meta.url),"--reopen","33",joined],{encoding:"utf8",env:{...process.env,BROADCASTER_USERS_CSV:a}});
    assert.equal(child.status,0,child.stderr||child.stdout);
    assert.equal((await listCheckinUsers()).length,33);
    console.log("OK checkin-concurrency-audit: per-file interleaving isolation,30+30 concurrent users, same-user once, failed replacement and queue recovery, malformed-data retention, fresh-process reopen; fixture files only, one writer process boundary");
  }finally{
    if(before===undefined)delete process.env.BROADCASTER_USERS_CSV;else process.env.BROADCASTER_USERS_CSV=before;
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(root,{recursive:true,force:true});
  }
}
