/** Registration persistence fixtures only: temporary files, no real users or network. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { upsertCheckinUser, listCheckinUsers, ensureUsersCsv } from "../src/modules/broadcaster/usersCsv.js";

globalThis.fetch = (() => { throw new Error("Network forbidden in registration fixture"); }) as typeof fetch;
if (process.argv[2] === "--reopen") {
  const before = await listCheckinUsers();
  assert.equal(before.length, Number(process.argv[3]));
  const original = before.find(user => user.userId === 800000)!;
  assert.equal(await upsertCheckinUser(800000, { firstName: "Changed duplicate fixture" }), false);
  const after = await listCheckinUsers();
  assert.equal(after.length, before.length);
  assert.deepEqual(after.find(user => user.userId === 800000), original);
  console.log("OK registration-durability child: registrations and original join metadata survive a fresh process");
} else {
 const directory = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-registration-durability-"));
 const usersPath = path.join(directory, "users.csv");
 process.env.BROADCASTER_USERS_CSV = usersPath;
 try {
  await upsertCheckinUser(800000, { firstName: "Existing fixture" });
  const requests = Array.from({ length: 50 }, (_, index) => upsertCheckinUser(800001 + index, { firstName: `Fixture ${index}` }));
  const settled = await Promise.allSettled(requests);
  const saved = await listCheckinUsers();
  const rejected = settled.filter(result => result.status === "rejected").length;
  assert.equal(rejected, 0, `All concurrent registrations must finish; rejected=${rejected}`);
  assert.equal(saved.length, 51, `Existing plus all 50 new registrations must persist; observed=${saved.length}`);
  assert.equal(new Set(saved.map(user => user.userId)).size, 51);
  const duplicates = await Promise.all(Array.from({ length: 30 }, () => upsertCheckinUser(810000, { firstName: "Same fixture" })));
  assert.equal(duplicates.filter(Boolean).length, 1, "Only one concurrent check-in for the same user is new");
  assert.equal((await listCheckinUsers()).length, 52);
  const child = spawnSync(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), fileURLToPath(import.meta.url), "--reopen", "52"], {
    env: { ...process.env, BROADCASTER_USERS_CSV: usersPath }, encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr || child.stdout);

  const oldAccess = fs.access;
  const beforeDenied = await fs.readFile(usersPath, "utf8");
  fs.access = async file => {
    if (String(file) === usersPath) throw Object.assign(new Error("Injected access denial"), { code: "EACCES" });
    return oldAccess(file);
  };
  try { await assert.rejects(ensureUsersCsv(), { code: "EACCES" }); }
  finally { fs.access = oldAccess; }
  assert.equal(await fs.readFile(usersPath, "utf8"), beforeDenied, "An access failure must not initialize an empty replacement");

  const oldRename = fs.rename;
  let rejectNextReplacement = true;
  fs.rename = async (from, to) => {
    if (String(to) === usersPath && rejectNextReplacement) {
      rejectNextReplacement = false;
      throw Object.assign(new Error("Injected replacement failure"), { code: "EIO" });
    }
    return oldRename(from, to);
  };
  try {
    await assert.rejects(upsertCheckinUser(820000, { firstName: "Failed fixture" }), { code: "EIO" });
    assert.equal(await fs.readFile(usersPath, "utf8"), beforeDenied, "A failed atomic replacement preserves the last good CSV");
  } finally { fs.rename = oldRename; }
  assert.equal(await upsertCheckinUser(820001, { firstName: "Next successful fixture" }), true, "A rejected mutation must not poison the queue");
  assert.equal((await listCheckinUsers()).length, 53);
  assert.ok(!(await fs.readdir(directory)).some(name => name.endsWith(".pending") || name.endsWith(".tmp")));

  process.env.BROADCASTER_USERS_CSV = path.join(directory, "corrupt.csv");
  await fs.writeFile(process.env.BROADCASTER_USERS_CSV, "unexpected,header\noriginal,data\n");
  await assert.rejects(upsertCheckinUser(830000, {}), /Invalid family registration CSV header/);
  assert.equal(await fs.readFile(process.env.BROADCASTER_USERS_CSV, "utf8"), "unexpected,header\noriginal,data\n");

  process.env.BROADCASTER_USERS_CSV = path.join(directory, "initially-missing.csv");
  await Promise.all(Array.from({ length: 20 }, (_, index) => upsertCheckinUser(840000 + index, { firstName: "First registration fixture" })));
  assert.equal((await listCheckinUsers()).length, 20, "Concurrent initialization cannot replace registrations with an empty CSV");
  console.log("OK registration-durability: parallel/dedup/restart/init/error/last-good-file preservation; single writer process, temporary data only");
 } finally {
  assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep));
  await fs.rm(directory, { recursive: true, force: true });
 }
}
