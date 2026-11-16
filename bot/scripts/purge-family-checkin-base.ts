/**
 * Очистка bot/data/users.csv — база «семьи» для рассылки анонсов.
 * Оставляет только создателя и Картель (как isBroadcasterAdmin).
 */
import { prisma } from "../src/db.js";
import { env } from "../src/env.js";
import { resolveBroadcasterAdminIds } from "../src/modules/broadcaster/broadcasterAdmin.js";
import { listCheckinUsers, purgeCheckinUsersExcept } from "../src/modules/broadcaster/usersCsv.js";

await prisma.$connect();

const keepIds = await resolveBroadcasterAdminIds(prisma, env);
const before = await listCheckinUsers();
const { kept, removed } = await purgeCheckinUsersExcept(keepIds);

console.log(
  JSON.stringify(
    {
      ok: true,
      keepIds,
      beforeCount: before.length,
      keptCount: kept.length,
      removedCount: removed.length,
      removedIds: removed.map((u) => u.userId),
      keptIds: kept.map((u) => u.userId),
    },
    null,
    2,
  ),
);

await prisma.$disconnect();
