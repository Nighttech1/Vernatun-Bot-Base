import assert from "node:assert/strict";
import type { GrowthEvent, PrismaClient } from "@prisma/client";
import { referral, toGrowthEvent, flushGrowthEvents } from "../src/modules/growth/feed.js";
import { matchAttendance } from "../src/modules/growth/attendance.js";

const ref = "V-202611-REL-03";
assert.equal(referral("/start gc_" + ref), ref);
assert.equal(referral("/start"), undefined);
assert.equal(referral("/start gc_bad?id"), undefined);
const roster = [
  { uid: "private-user-a", name: "Давид", username: "dave1" },
  { uid: "private-user-b", name: "Давид", username: "dave2" },
  { uid: "private-user-c", name: "Ани", username: null },
];
const lookup = async (name: string) => roster.filter(r => r.username === name);
assert.deepEqual(await matchAttendance("Пришли один и три.", roster, lookup), [roster[0],roster[2]]);
assert.deepEqual(await matchAttendance("Ани, 3",roster,lookup),[roster[2]]);
assert.deepEqual(await matchAttendance("@dave2",roster,lookup),[roster[1]]);
for (const bad of ["Давид", "не один, три", "0", "20", "@unknown", "три и никто", ""]) {
  await assert.rejects(matchAttendance(bad, roster, lookup));
}
const identity = "private identity key";
const reserved: GrowthEvent = {
  id: "r:private-user-a:meeting", userId: "private-user-a", kind: "registration",
  occurredAt: new Date("2026-11-30T20:55:00Z"), contentId: ref, deliveredAt: null,
};
const attended = { ...reserved, kind: "attendance", id:"a:private-user-a:meeting" };
assert.equal(toGrowthEvent(reserved,identity).personId, toGrowthEvent(attended,identity).personId);
assert.notEqual(toGrowthEvent(reserved,identity).id, toGrowthEvent(attended,identity).id);
let marked = 0;
const db = {growthEvent:{findMany:async()=>[reserved,attended],updateMany:async()=>{marked++;}}} as unknown as PrismaClient;
const posted: string[] = [];
const respond = (status: number, receipt = {accepted: 0, replayed: 2}): typeof fetch => async (_url, options) => {
  const body = String(options!.body);
  assert(!body.includes("private-user"));
  posted.push(body);
  return new Response(JSON.stringify(receipt), {status});
};
await assert.rejects(flushGrowthEvents(db, "token", identity, respond(503)));
await assert.rejects(flushGrowthEvents(db, "token", identity, respond(200, {accepted: 1, replayed: 0})));
assert.equal(marked,0);
await flushGrowthEvents(db,"token",identity,respond(200));
assert.equal(marked,1);
assert.equal(posted[0],posted[2]);
console.log("PASS referral, voice matching, ambiguity, idempotent private delivery and retry");
