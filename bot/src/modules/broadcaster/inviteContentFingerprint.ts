import fs from "node:fs/promises";
import { createHash } from "node:crypto";

export type InviteContentSnapshot = { announceText: string; photoFileId: string; photoBytes?: Buffer; sourceFingerprint: string };

/** Capture one immutable image+text pair; callers send these bytes rather than reopening a shared path. */
export async function captureInviteContent(source: { announceText: string; photoFileId?: string | null; localImagePath?: string | null; photoBytes?: Buffer }): Promise<InviteContentSnapshot> {
  if (!source.announceText.trim()) throw new Error("Announcement text is empty");
  const photoFileId = source.photoFileId?.trim() || "";
  const photoBytes = photoFileId ? undefined : source.photoBytes ? Buffer.from(source.photoBytes) : source.localImagePath ? await fs.readFile(source.localImagePath) : undefined;
  if (!photoFileId && (!photoBytes?.length || photoBytes.length > 20 * 1024 * 1024)) throw new Error("Announcement image is missing or too large");
  const photo = photoFileId ? { kind: "telegram-file", value: photoFileId } : { kind: "bytes-sha256", value: createHash("sha256").update(photoBytes!).digest("hex") };
  const sourceFingerprint = createHash("sha256").update(JSON.stringify({ version: 1, text: source.announceText, photo })).digest("hex");
  return { announceText: source.announceText, photoFileId, ...(photoBytes ? { photoBytes } : {}), sourceFingerprint };
}
