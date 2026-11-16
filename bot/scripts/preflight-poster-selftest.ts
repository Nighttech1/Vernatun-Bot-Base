import fs from "node:fs/promises";
import { ANNOUNCE_FONT_FILE } from "../src/modules/shared/announceFont.js";
import { parseAnnounceJson } from "../src/modules/preflightPoster/generateAnnounce.js";
import {
  generatePromoImage,
  MOD1_DRAFT_JPG,
  renderAnnouncePoster,
} from "../src/modules/preflightPoster/renderAnnouncePoster.js";

const sample = parseAnnounceJson(
  JSON.stringify({
    post_text: "Встречаемся в субботу! Ждём вас в клубе.",
    title: "ЧТО ДЕЛАЕТ ТЕБЯ СЧАСТЛИВЫМ? ДЕЛИМСЯ ИСТОРИЯМИ И МАЛЕНЬКИМИ РАДОСТЯМИ",
    subtitle: "Приготовьтесь делиться историями и маленькими радостями",
    date: "19 МАЯ 2026",
    time: "20:00",
    location: "ЦИФЕРБЛАТ, КУЗНЕЦКИЙ МОСТ",
    footer: "@mosarmclub | Vernatun",
  }),
);

if (!sample) {
  console.error("FAIL: parseAnnounceJson");
  process.exit(1);
}

if (sample.footer !== "@mosarmclub | Vernatun") {
  console.error("FAIL: footer not parsed", sample.footer);
  process.exit(1);
}

const withDefaultFooter = parseAnnounceJson(
  JSON.stringify({
    post_text: "Текст",
    title: "ЗАГОЛОВОК",
    subtitle: "подзаголовок",
    date: "1 янв",
    time: "19:00",
    location: "Ереван",
  }),
);
if (withDefaultFooter?.footer !== "ՍՊԱՍՈՒՄ ԵՆՔ ՔԵԶ!") {
  console.error("FAIL: default footer missing", withDefaultFooter?.footer);
  process.exit(1);
}

const capsDate = parseAnnounceJson(
  JSON.stringify({
    post_text: "Текст",
    title: "ЗАГОЛОВОК",
    subtitle: "подзаголовок",
    date: "19 МАЯ 2026",
    time: "20:00",
    location: "Ереван",
  }),
);
if (capsDate?.date !== "19 мая 2026") {
  console.error("FAIL: date should be lowercase", capsDate?.date);
  process.exit(1);
}

let hasFont = false;
try {
  await fs.access(ANNOUNCE_FONT_FILE);
  hasFont = true;
} catch {
  console.warn("WARN: нет", ANNOUNCE_FONT_FILE, "— Bodoni не встроен в SVG");
}

const longLoc = await generatePromoImage({
  title: sample.title,
  subtitle: sample.subtitle,
  date: sample.date,
  time: sample.time,
  location:
    "Место: кафе Vernatun, ул. Армянский переулок, дом 12, корпус 2, второй этаж, зал «Ереван»",
  footer: sample.footer,
});
if (!longLoc.ok) {
  console.error("FAIL: long location poster", longLoc.error);
  process.exit(1);
}

const promo = await generatePromoImage({
  title: sample.title,
  subtitle: sample.subtitle,
  date: sample.date,
  time: sample.time,
  location: sample.location,
  footer: sample.footer,
});

if (!promo.ok) {
  console.error("FAIL: generatePromoImage", promo.error);
  process.exit(1);
}

if (promo.path !== MOD1_DRAFT_JPG) {
  console.error("FAIL: неверный путь", promo.path);
  process.exit(1);
}

const stat = await fs.stat(promo.path);
if (stat.size < 200) {
  console.error("FAIL: mod1_draft.jpg слишком мал");
  process.exit(1);
}

const img = await renderAnnouncePoster(sample);
if (!img.ok) {
  console.error("FAIL: renderAnnouncePoster", img.error);
  process.exit(1);
}

console.log("OK preflight-poster:selftest", {
  jpgPath: promo.path,
  jpgBytes: stat.size,
  bufferBytes: img.png.length,
  font: hasFont,
});
