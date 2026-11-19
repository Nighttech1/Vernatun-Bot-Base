import fs from "node:fs/promises";
import path from "node:path";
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
};

type MetaFile = {
  announceText: string;
  topicTitle?: string | null;
  photoFileId?: string | null;
  hasLocalImage?: boolean;
  publishedAt: string;
};

export async function saveLastMeetingAnnounceFromPublish(opts: {
  text: string;
  topicTitle?: string | null;
  photoFileId?: string | null;
  pngBuffer?: Buffer;
}): Promise<void> {
  const text = opts.text;
  if (!text.trim()) return;

  const metaPath = resolveMetaPath();
  const imagePath = resolveImagePath();
  await fs.mkdir(path.dirname(metaPath), { recursive: true });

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
    publishedAt: new Date().toISOString(),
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
  topicTitle?: string | null;
} | null> {
  const parsed = await readMetaFile();
  if (!parsed) return null;
  const announceText = typeof parsed.announceText === "string" ? parsed.announceText : "";
  if (!announceText.trim()) return null;
  return {
    announceText,
    topicTitle: resolveAnnouncementTopic(announceText, parsed.topicTitle),
    publishedAt: parsed.publishedAt ?? "",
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
    publishedAt: parsed.publishedAt ?? "",
  };
}

