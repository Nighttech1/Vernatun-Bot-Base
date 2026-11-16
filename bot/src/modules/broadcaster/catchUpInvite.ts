import { Input, type Telegram } from "telegraf";
import type { EnvShape } from "../../env.js";
import { resolveBotCreatorTelegramUserId } from "../../admin/cartelAuth.js";
import { sendLessonAnnounceAttendancePoll } from "../../content/lessonAnnounceAttendancePoll.js";
import {
  INVITE_MEETING_POLL_OPTIONS,
  INVITE_MEETING_POLL_QUESTION,
} from "./registerBroadcaster.constants.js";
import { registerInvitePoll } from "./invitePollRegistry.js";
import { getInviteAudienceMode } from "./inviteAudienceMode.js";
import { loadLastMeetingAnnounce } from "./lastMeetingAnnounce.js";
import { getLatestInviteBroadcastMeta } from "./latestInviteBroadcast.js";
import { isBeforeMeetingDay, parseMeetingDateYmd } from "./meetingDateParse.js";
import { buildPersonalInviteCaption } from "./inviteCaption.js";
import type { CheckinUser } from "./usersCsv.js";
import { planPhotoWithText } from "../shared/telegramLongCaption.js";
import { captureInviteContent } from "./inviteContentFingerprint.js";

export async function resolveActiveInviteMeetingDateYmd(): Promise<string | null> {
  const meta = await getLatestInviteBroadcastMeta();
  if (meta?.meetingDateYmd) return meta.meetingDateYmd;

  const announce = await loadLastMeetingAnnounce();
  if (!announce?.announceText) return null;
  return parseMeetingDateYmd(announce.announceText);
}

export function shouldSendCatchUpInvite(meetingDateYmd: string | null, now = new Date()): boolean {
  if (!meetingDateYmd) return false;
  return isBeforeMeetingDay(meetingDateYmd, now);
}

/**
 * Новому члену семьи — анонс + опрос последней рассылки, если встреча ещё впереди.
 */
export async function trySendCatchUpInviteToNewMember(
  telegram: Telegram,
  user: CheckinUser,
  env?: EnvShape,
): Promise<boolean> {
  const meta = await getLatestInviteBroadcastMeta();
  if (!meta?.broadcastId || !meta.sourceFingerprint || !meta.meetingDateYmd || meta.audienceMode !== "all") return false;

  if (env) {
    const audience = await getInviteAudienceMode();
    if (audience === "creator_only") {
      const creatorId = resolveBotCreatorTelegramUserId(env);
      if (creatorId == null || user.userId !== creatorId) {
        console.log(
          `[broadcaster] catch-up skip user_id=${user.userId} (invite audience=creator_only)`,
        );
        return false;
      }
    }
  }

  const meetingYmd = meta.meetingDateYmd;
  if (!shouldSendCatchUpInvite(meetingYmd)) return false;

  const announce = await loadLastMeetingAnnounce();
  if (!announce) return false;
  let captured;
  try { captured = await captureInviteContent(announce); } catch { return false; }
  if (captured.sourceFingerprint !== meta.sourceFingerprint || parseMeetingDateYmd(captured.announceText) !== meetingYmd) return false;
  const photo = captured.photoFileId || Input.fromBuffer(captured.photoBytes!, "announce.png");
  const caption = buildPersonalInviteCaption(user, captured.announceText);
  const plan = planPhotoWithText(caption);

  try {
    if (plan.mode === "caption") {
      await telegram.sendPhoto(user.userId, photo, { caption: plan.caption });
    } else {
      await telegram.sendPhoto(user.userId, photo, { caption: plan.photoCaption });
      for (const part of plan.bodyParts) {
        await telegram.sendMessage(user.userId, part);
      }
    }
    console.log(`[broadcaster] catch-up invite user_id=${user.userId} meeting=${meetingYmd}`);

    const poll = await sendLessonAnnounceAttendancePoll(
      telegram,
      user.userId,
      INVITE_MEETING_POLL_QUESTION,
      INVITE_MEETING_POLL_OPTIONS,
    );
    if (poll.poll?.id) {
      await registerInvitePoll(poll.poll.id, {
        broadcastId: meta.broadcastId,
        userId: user.userId,
        link: captured.announceText.slice(0, 200),
        requiresPayment: meta.requiresPayment === true,
      });
    }
    return true;
  } catch (e) {
    console.warn(`[broadcaster] catch-up invite failed user_id=${user.userId}:`, e);
    return false;
  }
}
