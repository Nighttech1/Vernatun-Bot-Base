import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { listenForFamilySubscriptions } from "../src/modules/broadcaster/familySubscription.js";
import { listCheckinUsers } from "../src/modules/broadcaster/usersCsv.js";
import { resolveInviteRecipients } from "../src/modules/broadcaster/inviteRecipients.js";

const root = await mkdtemp(path.join(os.tmpdir(), "family-invites-"));
process.env.BROADCASTER_USERS_CSV = path.join(root, "users.csv");
const token = "fixture";
const socketPath = path.join(root, "bot.sock");
const server = await listenForFamilySubscriptions(token, socketPath);
try {
  const data = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: 42, first_name: "Test" }),
  });
  const key = createHmac("sha256", "WebAppData").update(token).digest();
  const check = [...data].map(([k, v]) => k + "=" + v).join("\n");
  data.set("hash", createHmac("sha256", key).update(check).digest("hex"));
  const call = (method: string, signed = data.toString()) => new Promise<[number, string]>((resolve, reject) => {
    const req = request({ socketPath, path: "/invites", method, headers: { authorization: "tma " + signed } }, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolve([res.statusCode!, body]));
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal((await call("POST", "invalid"))[0], 401);
  assert.deepEqual(await call("GET"), [200, '{"subscribed":false}']);
  assert.equal((await listCheckinUsers()).length, 0);
  await Promise.all([call("POST"), call("POST")]);
  assert.deepEqual(await call("GET"), [200, '{"subscribed":true}']);
  const users = await listCheckinUsers();
  assert.deepEqual(users.map(u => u.userId), [42]);
  assert.deepEqual(resolveInviteRecipients(1, {}, users).map(u => u.userId), [42, 1]);
} finally {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
}
