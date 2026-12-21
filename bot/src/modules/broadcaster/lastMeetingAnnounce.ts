import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { checkInviteMeetingFreshness } from "./inviteMeetingFreshness.js";
import { fileURLToPath } from "node:url";
import { resolveAnnouncementTopic } from "./announcementTopic.js";

const botRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const defaultMetaPath = path.join(botRootDir, "data", "last_meeting_announce.json");
const defaultImagePath = path.join(botRootDir, "data", "last_meeting_announce.png");

function resolveMetaPath(): string {
  const o = process.env.BROADCASTER_LAST_ANNOUNCE_META?.trim();
  return o || defaultMetaPath;
}

function resolveImagePath(): string {
  const o = process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE?.trim();
  return o || defaultImagePath;
}

export type LastMeetingAnnounce = {
  announceText: string;
  topicTitle?: string | null;
  photoFileId: string | null;
  localImagePath: string | null;
  publishedAt: string;
  approvedAt?: string;
};

type MetaFile = {
  announceText: string;
  topicTitle?: string | null;
  photoFileId?: string | null;
  hasLocalImage?: boolean;
  publishedAt: string;
  approvedAt?: string;
};

type PublishedInvite = LastMeetingAnnounce & { meetingStart: number; photoBytes?: Buffer };

function meetingStart(text: string, now: Date): number | null {
  const date = checkInviteMeetingFreshness(text, now);
  if (!date.ok) return null;
  const lines = text.split("\n");
  const when = lines.find(line => /(?:дата и время|время|начало)\s*:/iu.test(line) && /\d[:-]\d{2}/.test(line))
    ?? lines.find(line => /\d[:-]\d{2}/.test(line)) ?? "";
  const clock = /(?:^|[^\d])([01]?\d|2[0-3])[:-]([0-5]\d)(?!\d)/.exec(when);
  // Older publications sometimes contain only a day. Keep them eligible through that Moscow day.
  const time = clock ? clock[1]!.padStart(2, "0") + ":" + clock[2] + ":00" : "23:59:59";
  const start = Date.parse(date.meetingDateYmd + "T" + time + "+03:00");
  return start > now.getTime() ? start : null;
}

function publicationDir(): string {
  return resolveMetaPath() + ".upcoming";
}

async function rememberPublication(announce: LastMeetingAnnounce, image?: Buffer): Promise<void> {
  const start = meetingStart(announce.announceText, new Date());
  if (start === null) return;
  const bytes = announce.photoFileId ? undefined : image ??
    (announce.localImagePath ? await fs.readFile(announce.localImagePath) : undefined);
  if (!announce.photoFileId && !bytes?.length) return;
  const dir = publicationDir();
  await fs.mkdir(dir, { recursive: true });
  for (const name of await fs.readdir(dir)) {
    if (/^\d+\.json$/.test(name) && Number.parseInt(name, 10) <= Date.now()) {
      await fs.rm(path.join(dir, name), { force: true });
    }
  }
  const temp = path.join(dir, randomUUID() + ".tmp");
  try {
    await fs.writeFile(temp, JSON.stringify({ ...announce, localImagePath: null, png: bytes?.toString("base64") }));
    await fs.rename(temp, path.join(dir, start + ".json"));
  } finally {
    await fs.rm(temp, { force: true });
  }
}

export async function loadNextPublishedAnnounce(now = new Date()): Promise<PublishedInvite | null> {
  const dir = publicationDir();
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    files = [];
  }
  const starts = files.filter(name => /^\d+\.json$/.test(name))
    .map(name => Number.parseInt(name, 10)).filter(start => start > now.getTime()).sort((a,b) => a-b);
  const legacy = await loadLastMeetingAnnounce();
  const legacyStart = legacy && meetingStart(legacy.announceText, now);
  const first = starts[0];
  if (legacy && legacyStart !== null && (first === undefined || legacyStart < first)) {
    return { ...legacy, meetingStart: legacyStart };
  }
  if (first === undefined) return null;
  const { png, ...announce } = JSON.parse(await fs.readFile(path.join(dir, first + ".json"), "utf8")) as
    LastMeetingAnnounce & { png?: string };
  return { ...announce, meetingStart: first, photoBytes: png ? Buffer.from(png, "base64") : undefined };
}

export async function saveLastMeetingAnnounceFromPublish(opts: {
  text: string;
  topicTitle?: string | null;
  photoFileId?: string | null;
  pngBuffer?: Buffer;
  approvedAt?: string;
}): Promise<void> {
  const text = opts.text;
  if (!text.trim()) return;

  const metaPath = resolveMetaPath();
  const imagePath = resolveImagePath();
  await fs.mkdir(path.dirname(metaPath), { recursive: true });

  // Preserve the pre-upgrade publication before replacing its shared image.
  const previous = await loadLastMeetingAnnounce();
  if (previous) {
    const start = meetingStart(previous.announceText, new Date());
    if (start !== null && !(await fs.stat(path.join(publicationDir(), start + ".json")).catch(() => null))) {
      await rememberPublication(previous);
    }
  }
  const publishedAt = new Date().toISOString();
  const approvedAt=opts.approvedAt ?? publishedAt;
  await rememberPublication({
    announceText: text, topicTitle: resolveAnnouncementTopic(text, opts.topicTitle),
    photoFileId: opts.photoFileId?.trim() || null, localImagePath: null, publishedAt, approvedAt,
  }, opts.pngBuffer);

  let hasLocalImage = false;
  if (opts.pngBuffer && opts.pngBuffer.length > 0) {
    await fs.writeFile(imagePath, opts.pngBuffer);
    hasLocalImage = true;
  }

  const meta: MetaFile = {
    announceText: text,
    topicTitle: resolveAnnouncementTopic(text, opts.topicTitle),
    photoFileId: opts.photoFileId?.trim() || null,
    hasLocalImage,
    publishedAt, approvedAt,
  };
  await fs.writeFile(metaPath, JSON.stringify(meta, null, 2), "utf8");
}

async function readMetaFile(): Promise<MetaFile | null> {
  const metaPath = resolveMetaPath();
  let raw: string;
  try {
    raw = await fs.readFile(metaPath, "utf8");
  } catch {
    return null;
  }
  try {
    return JSON.parse(raw) as MetaFile;
  } catch {
    return null;
  }
}

/** Только текст последнего анонса (для карточек слов) — картинка не обязательна. */
export async function loadLastMeetingAnnounceText(): Promise<{
  announceText: string;
  publishedAt: string;
  approvedAt?: string;
  topicTitle?: string | null;
} | null> {
  const parsed = await readMetaFile();
  if (!parsed) return null;
  const announceText = typeof parsed.announceText === "string" ? parsed.announceText : "";
  if (!announceText.trim()) return null;
  return {
    announceText,
    topicTitle: resolveAnnouncementTopic(announceText, parsed.topicTitle),
    publishedAt: parsed.publishedAt ?? "", approvedAt:parsed.approvedAt,
  };
}

export async function loadLastMeetingAnnounce(): Promise<LastMeetingAnnounce | null> {
  const parsed = await readMetaFile();
  if (!parsed) return null;

  const announceText = typeof parsed.announceText === "string" ? parsed.announceText : "";
  if (!announceText.trim()) return null;

  const imagePath = resolveImagePath();
  let localImagePath: string | null = null;
  if (parsed.hasLocalImage) {
    try {
      await fs.access(imagePath);
      localImagePath = imagePath;
    } catch {
      /* файла нет */
    }
  }

  const photoFileId = parsed.photoFileId?.trim() || null;
  if (!photoFileId && !localImagePath) return null;

  return {
    announceText,
    photoFileId,
    topicTitle: resolveAnnouncementTopic(announceText, parsed.topicTitle),
    localImagePath,
    publishedAt: parsed.publishedAt ?? "", approvedAt:parsed.approvedAt,
  };
}
