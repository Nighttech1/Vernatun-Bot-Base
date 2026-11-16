import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildFamilyCheckinBaseMessages } from "../src/modules/broadcaster/familyCheckinBase.js";
import {
  purgeCheckinUsersExcept,
  sortCheckinUsersNewestFirst,
  upsertCheckinUser,
  type CheckinUser,
} from "../src/modules/broadcaster/usersCsv.js";

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "family-checkin-base-selftest-"));
const usersPath = path.join(tmpRoot, "users.csv");
process.env.BROADCASTER_USERS_CSV = usersPath;

await upsertCheckinUser(100001, { username: "alpha", firstName: "Альфа" });
await new Promise((r) => setTimeout(r, 20));
await upsertCheckinUser(100002, { username: "beta", firstName: "Бета" });

const messages = await buildFamilyCheckinBaseMessages();
const joined = messages.join("\n");
if (!joined.includes("100001") || !joined.includes("100002") || !joined.includes("Всего отметились: <b>2</b>")) {
  console.error("FAIL buildFamilyCheckinBaseMessages", messages);
  process.exit(1);
}

const idxNew = joined.indexOf("100002");
const idxOld = joined.indexOf("100001");
if (idxNew < 0 || idxOld < 0 || idxNew > idxOld) {
  console.error("FAIL newest-first order expected 100002 before 100001", messages);
  process.exit(1);
}

const sorted = sortCheckinUsersNewestFirst([
  { userId: 1, username: "a", firstName: "A", joinedDate: "2024-01-01T00:00:00.000Z" },
  { userId: 2, username: "b", firstName: "B", joinedDate: "2026-01-01T00:00:00.000Z" },
  { userId: 3, username: "c", firstName: "C", joinedDate: "" },
] as CheckinUser[]);
if (sorted[0]?.userId !== 2 || sorted[2]?.userId !== 3) {
  console.error("FAIL sortCheckinUsersNewestFirst", sorted);
  process.exit(1);
}

const purge = await purgeCheckinUsersExcept(new Set([100002]));
if (purge.removed.length !== 1 || purge.removed[0]?.userId !== 100001) {
  console.error("FAIL purgeCheckinUsersExcept removed", purge);
  process.exit(1);
}
if (purge.kept.length !== 1 || purge.kept[0]?.userId !== 100002) {
  console.error("FAIL purgeCheckinUsersExcept kept", purge);
  process.exit(1);
}

const after = await buildFamilyCheckinBaseMessages();
if (!after[0]?.includes("Всего отметились: <b>1</b>") || after.join("").includes("100001")) {
  console.error("FAIL after purge base message", after);
  process.exit(1);
}

console.log("OK family-checkin-base:selftest");
await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
