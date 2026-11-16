import assert from "node:assert/strict";

function parseAddPointsArgs(text: string) {
  const parts = text.trim().split(/\s+/).slice(1);
  if (parts.length < 2) return { error: "need args" };
  const whoRaw = parts[0]!.replace(/^@/, "").trim();
  const delta = Number(parts[1]);
  if (/^\d+$/.test(whoRaw)) return { kind: "id" as const, targetId: Number(whoRaw), delta };
  return { kind: "username" as const, username: whoRaw.toLowerCase(), delta };
}

const byId = parseAddPointsArgs("/add_points 558831784 100");
assert.equal(byId.kind, "id");
assert.equal((byId as { targetId: number }).targetId, 558831784);

const byUser = parseAddPointsArgs("/add_points @Yevgeniap 50");
assert.equal(byUser.kind, "username");
assert.equal((byUser as { username: string }).username, "yevgeniap");

console.log("OK add-points-parse:selftest");
