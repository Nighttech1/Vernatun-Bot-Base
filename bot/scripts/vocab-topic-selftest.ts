import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { extractAnnouncementTopic, resolveAnnouncementTopic } from "../src/modules/broadcaster/announcementTopic.js";
import { saveLastMeetingAnnounceFromPublish, loadLastMeetingAnnounceText } from "../src/modules/broadcaster/lastMeetingAnnounce.js";

const title = "Честность против вежливости";
for (const text of [`Тема: ${title}`, `🎓 Тема встречи: «${title}»`, `<b>${title}</b>\nДата: 21 ноября`, `# ${title}\nВстречаемся в клубе`, `Приглашаем на тему «${title}»`]) assert.equal(extractAnnouncementTopic(text), title);
for (const text of ["Тема: Дом\nТема: Работа", "<b>19 ноября, 19:00</b>\nПриходите общаться!", "<b>Вернатун — разговорный клуб</b>", "Поговорим о честности и вежливости: когда смягчённый ответ помогает", "Дата: 21 ноября\nМесто: кафе", ""]) assert.equal(extractAnnouncementTopic(text), null, text);
const longTitle = "Т".repeat(160);
assert.equal(extractAnnouncementTopic('Поговорим на тему «Дом»\nПоговорим на тему «Работа»'), null);
assert.equal(extractAnnouncementTopic('Тема: Дом\nПоговорим на тему «Работа»'), null);
assert.equal(extractAnnouncementTopic(`Тема: ${longTitle}`), longTitle);
assert.equal(extractAnnouncementTopic(`Тема: ${longTitle}я`), null);
assert.equal(resolveAnnouncementTopic("Тема: Модель изменила название", title), title);
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-topic-source-"));
const previous = { meta: process.env.BROADCASTER_LAST_ANNOUNCE_META, image: process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE };
process.env.BROADCASTER_LAST_ANNOUNCE_META = path.join(dir, "published.json");
process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE = path.join(dir, "published.png");
try {
  await saveLastMeetingAnnounceFromPublish({ text: "Published prose without a topic label", topicTitle: title });
  assert.equal((await loadLastMeetingAnnounceText())?.topicTitle, title);
  await fs.writeFile(process.env.BROADCASTER_LAST_ANNOUNCE_META, JSON.stringify({ announceText: `Тема: ${title}`, publishedAt: "2026-11-19T00:00:00.000Z" }));
  assert.equal((await loadLastMeetingAnnounceText())?.topicTitle, title);
  await fs.writeFile(process.env.BROADCASTER_LAST_ANNOUNCE_META, JSON.stringify({ announceText: "Разговорный анонс без явного названия", publishedAt: "2026-11-19T00:00:00.000Z" }));
  assert.equal((await loadLastMeetingAnnounceText())?.topicTitle, null);
} finally {
  if (previous.meta === undefined) delete process.env.BROADCASTER_LAST_ANNOUNCE_META; else process.env.BROADCASTER_LAST_ANNOUNCE_META = previous.meta;
  if (previous.image === undefined) delete process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE; else process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE = previous.image;
  await fs.rm(dir, { recursive: true, force: true });
}
console.log("PASS exact published-topic source: metadata roundtrip, explicit legacy markup, ambiguous/date/prose rejection, 160-character boundary");
