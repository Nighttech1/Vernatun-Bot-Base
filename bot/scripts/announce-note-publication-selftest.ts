import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Telegram } from "telegraf";
import type { EnvShape } from "../src/env.js";
import { publishAnnounceApproved } from "../src/modules/preflightPoster/publishApproved.js";
import { loadLastMeetingAnnounce, loadLastMeetingAnnounceText } from "../src/modules/broadcaster/lastMeetingAnnounce.js";

// Only mocked transport and isolated archive paths. Never dispatch a real update.
const root = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-note-publication-"));
const oldMeta = process.env.BROADCASTER_LAST_ANNOUNCE_META;
const oldImage = process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE;
process.env.BROADCASTER_LAST_ANNOUNCE_META = path.join(root, "archive.json");
process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE = path.join(root, "archive.png");
try {
  const rawNote = '  Оплата: <не менять> & «кавычки»\r\n---\r\n*звёзды*\r\n  Хвост  \n';
  const env = { telegramChannelId: "offline-channel", mainChatId: undefined } as EnvShape;
  for (const body of ["Короткое описание.", "Длинное описание встречи. ".repeat(210)]) {
    const text = `${body}\n\n${rawNote}`;
    const photos: { id: unknown; extra: { caption: string; parse_mode?: unknown } }[] = [];
    const messages: { id: unknown; text: string; extra: unknown }[] = [];
    const transport = {
      sendPhoto: async (id: unknown, _photo: unknown, extra: { caption: string }) => { photos.push({ id, extra }); return {}; },
      sendMessage: async (id: unknown, content: string, extra: unknown) => { messages.push({ id, text: content, extra }); return {}; },
    } as unknown as Telegram;
    assert.deepEqual(await publishAnnounceApproved(transport, env, "main_only", text, Buffer.from("fixture-image")), { ok: true, sent: 1 });
    assert.equal(photos.length, 1);
    assert.equal(photos[0]!.id, "offline-channel");
    assert.equal(photos[0]!.extra.parse_mode, undefined, "Raw note must be plain Telegram text, not parsed HTML");
    const delivered = text.length <= 1024 ? photos[0]!.extra.caption : messages.map(item => item.text).join("");
    assert.equal(delivered, text, "Actual publish adapter preserves every note character across caption/chunks");
    assert.ok(messages.every(item => item.id === "offline-channel" && item.text.length <= 4096));
    const saved = JSON.parse(await fs.readFile(process.env.BROADCASTER_LAST_ANNOUNCE_META!, "utf8"));
    assert.equal(saved.announceText, text, "Archive must preserve the raw note too");
    assert.equal((await loadLastMeetingAnnounceText())?.announceText, text);
    assert.equal((await loadLastMeetingAnnounce())?.announceText, text);
  }
  console.log("OK announce-note-publication-selftest: mock actual caption/chunk transport and archive roundtrip preserve raw note including HTML punctuation, CRLF and trailing newline");
} finally {
  if (oldMeta === undefined) delete process.env.BROADCASTER_LAST_ANNOUNCE_META; else process.env.BROADCASTER_LAST_ANNOUNCE_META = oldMeta;
  if (oldImage === undefined) delete process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE; else process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE = oldImage;
  await fs.rm(root, { recursive: true, force: true });
}
