/**
 * Проверка порядка крупных разделов в /help (без Telegram).
 */
import assert from "node:assert/strict";
import { buildHelpMessages } from "../src/help/registerHelpCommand.js";

/** Уникальные фрагменты заголовков в требуемом порядке (см. registerHelpCommand). */
const SECTION_MARKERS = [
  "1.0 👥 УЧАСТНИКАМ — В ОБЩЕМ КЛУБНОМ ЧАТЕ",
  "1.1 ПРОВЕРКИ — ЛИЧКА, КАРТЕЛЬ / СОЗДАТЕЛЬ",
  "1.2 БЛОК «КАРТЕЛЬ» — ЛИЧКА",
  "1.3 АНОНСЫ ВСТРЕЧ — ЛИЧКА, КАРТЕЛЬ",
  "1.4 ДРАМЫ И ЗВАНИЯ — ЛИЧКА, АДМИН / КАРТЕЛЬ",
  "1.5 УЧЕБНЫЙ МАТЕРИАЛ И БАЗА ЗНАНИЙ — ЛИЧКА, АДМИН / КАРТЕЛЬ",
  "1.6 ДЕСЯТЬ СЛОВ НЕДЕЛИ — ЛИЧКА, АДМИН",
  "1.7 КОМАНДЫ ВИКТОРИН — ЛИЧКА, АДМИН / КАРТЕЛЬ",
  "1.8 ИГРЫ — В ТЕМЕ «Խաղեր» (ФОРУМ)",
  "1.9 НАСТРОЙКИ ИГР С НЕЙРОСЕТЬЮ — ЛИЧКА, АДМИН",
  "1.10 ПОСТЫ ИЗ НОВОСТЕЙ И ЧЕРНОВИКИ — ЛИЧКА, АДМИН",
] as const;

function main(): void {
  const joined = buildHelpMessages().join("\n");
  let prev = -1;
  for (const m of SECTION_MARKERS) {
    const idx = joined.indexOf(m);
    assert.ok(idx >= 0, `Раздел не найден в справке: ${m}`);
    assert.ok(idx > prev, `Нарушен порядок разделов: «${m}» раньше предыдущего (prev=${prev}, idx=${idx})`);
    prev = idx;
  }
  console.log("help-selftest: OK (порядок разделов /help)");
}

main();
