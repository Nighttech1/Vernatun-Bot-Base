import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../../env.js";
import {
  isCartelMember,
  loadCartelIds,
  resolveBotCreatorTelegramUserId,
} from "../../admin/cartelAuth.js";

/** Админы модуля 3: явный список из .env + создатель + Картель. */
export async function isBroadcasterAdmin(
  prisma: PrismaClient,
  env: EnvShape,
  uid: number,
): Promise<boolean> {
  if (env.broadcasterAdminIds.includes(uid)) return true;
  const creator = resolveBotCreatorTelegramUserId(env);
  if (creator !== null && uid === creator) return true;
  if (env.cartelTelegramUserIdsFromEnv.includes(uid)) return true;
  return isCartelMember(prisma, env, uid);
}

export async function resolveBroadcasterAdminIds(
  prisma: PrismaClient,
  env: EnvShape,
): Promise<number[]> {
  const set = new Set<number>(env.broadcasterAdminIds);
  const creator = resolveBotCreatorTelegramUserId(env);
  if (creator !== null) set.add(creator);
  for (const id of env.cartelTelegramUserIdsFromEnv) set.add(id);
  for (const id of await loadCartelIds(prisma)) set.add(id);
  return [...set];
}
