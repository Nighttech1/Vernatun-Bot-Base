import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { EnvShape } from "../src/env.js";
import {
  formatInviteAudienceModeRu,
  getInviteAudienceMode,
  parseInviteAudienceMode,
  setInviteAudienceMode,
} from "../src/modules/broadcaster/inviteAudienceMode.js";
import {
  resolveInviteRecipients,
  resolveInviteRecipientsForMode,
} from "../src/modules/broadcaster/inviteRecipients.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "invite-audience-"));
process.env.BROADCASTER_INVITE_AUDIENCE = path.join(tmpRoot, "mode.json");

assert(parseInviteAudienceMode("all") === "all", "parse all");
assert(parseInviteAudienceMode("creator_only") === "creator_only", "parse creator");
assert(parseInviteAudienceMode("тест") === "creator_only", "parse ru test");
assert(parseInviteAudienceMode("bogus") === null, "parse reject");
assert(formatInviteAudienceModeRu("all").includes("всем"), "format all");
assert(formatInviteAudienceModeRu("creator_only").includes("создателю"), "format creator");

const mode0 = await getInviteAudienceMode();
assert(mode0 === "creator_only", "default creator_only");

await setInviteAudienceMode("all");
assert((await getInviteAudienceMode()) === "all", "set all");
await setInviteAudienceMode("creator_only");
assert((await getInviteAudienceMode()) === "creator_only", "set creator");

const env = {
  botCreatorTelegramUserId: 111,
  contentModerationTelegramUserId: null,
} as EnvShape;

const base = [
  { userId: 900001, username: "u1", firstName: "А", joinedDate: "" },
  { userId: 111, username: "creator", firstName: "Созд", joinedDate: "" },
  { userId: 222, username: "other", firstName: "Друг", joinedDate: "" },
];

const all = resolveInviteRecipientsForMode("all", env, 999, { firstName: "Админ" }, base);
assert(all.length === 4, `all includes admin+3 base got ${all.length}`);
assert(all.some((u) => u.userId === 999), "admin in all");

const only = resolveInviteRecipientsForMode(
  "creator_only",
  env,
  999,
  { firstName: "Админ" },
  base,
);
assert(only.length === 1 && only[0]!.userId === 111, "creator_only = creator id");
assert(only[0]!.username === "creator", "creator from base");

const onlyNoBase = resolveInviteRecipientsForMode(
  "creator_only",
  env,
  999,
  { firstName: "Админ" },
  [{ userId: 900001, username: "u1", firstName: "А", joinedDate: "" }],
);
assert(onlyNoBase.length === 1 && onlyNoBase[0]!.userId === 111, "creator synthetic");

const legacy = resolveInviteRecipients(2013508134, { firstName: "Админ" }, [
  { userId: 900001, username: "test_user", firstName: "Тест", joinedDate: "" },
]);
assert(legacy.length === 2, "legacy resolve still works");

console.log("OK invite-audience:selftest");
await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
