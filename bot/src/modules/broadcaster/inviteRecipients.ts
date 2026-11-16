import type { EnvShape } from "../../env.js";
import { resolveBotCreatorTelegramUserId } from "../../admin/cartelAuth.js";
import type { InviteAudienceMode } from "./inviteAudienceMode.js";
import type { CheckinUser } from "./usersCsv.js";
import { listCheckinUsers } from "./usersCsv.js";

/** Все из базы + инициатор рассылки (чтобы админ тоже получил тестовое приглашение). */
export function resolveInviteRecipients(
  adminUserId: number,
  adminInfo?: { username?: string; firstName?: string },
  checkinUsers?: CheckinUser[],
): CheckinUser[] {
  const users = checkinUsers ?? [];
  const byId = new Map<number, CheckinUser>();
  for (const u of users) {
    byId.set(u.userId, u);
  }
  if (!byId.has(adminUserId)) {
    byId.set(adminUserId, {
      userId: adminUserId,
      username: adminInfo?.username?.replace(/^@/, "") ?? "",
      firstName: adminInfo?.firstName?.trim() ?? "",
      joinedDate: new Date().toISOString(),
    });
  }
  return [...byId.values()];
}

/**
 * Список получателей с учётом рычага: всем / только создателю.
 * creator_only → BOT_CREATOR (или модератор из .env), иначе инициатор рассылки.
 */
export function resolveInviteRecipientsForMode(
  mode: InviteAudienceMode,
  env: EnvShape,
  adminUserId: number,
  adminInfo?: { username?: string; firstName?: string },
  checkinUsers?: CheckinUser[],
): CheckinUser[] {
  if (mode === "creator_only") {
    const creatorId = resolveBotCreatorTelegramUserId(env) ?? adminUserId;
    const fromBase = (checkinUsers ?? []).find((u) => u.userId === creatorId);
    if (fromBase) return [fromBase];
    const isAdmin = creatorId === adminUserId;
    return [
      {
        userId: creatorId,
        username: isAdmin ? (adminInfo?.username?.replace(/^@/, "") ?? "") : "",
        firstName: isAdmin ? (adminInfo?.firstName?.trim() ?? "") : "",
        joinedDate: new Date().toISOString(),
      },
    ];
  }
  return resolveInviteRecipients(adminUserId, adminInfo, checkinUsers);
}

export async function listInviteRecipients(
  adminUserId: number,
  adminInfo?: { username?: string; firstName?: string },
  opts?: { mode?: InviteAudienceMode; env?: EnvShape },
): Promise<CheckinUser[]> {
  const users = await listCheckinUsers();
  if (opts?.mode != null && opts.env) {
    return resolveInviteRecipientsForMode(opts.mode, opts.env, adminUserId, adminInfo, users);
  }
  return resolveInviteRecipients(adminUserId, adminInfo, users);
}
