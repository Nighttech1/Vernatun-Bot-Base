/**
 * Проверка rss-parser: без аргументов — офлайн-XML; с URL — реальная лента.
 * Пример: npx tsx scripts/rss-selftest.ts https://example.com/feed.xml
 */
import Parser from "rss-parser";

const parser = new Parser({ timeout: 25000, headers: { "User-Agent": "VernatunBot/1.0" } });

const OFFLINE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Test</title>
<item><title>Тестовая новость</title><link>https://example.com/a</link><guid>g1</guid></item>
</channel></rss>`;

async function main() {
  const url = process.argv[2];
  if (url) {
    const feed = await parser.parseURL(url);
    const first = feed.items?.[0];
    if (!first) {
      console.error("Нет элементов");
      process.exit(1);
    }
    console.log("OK network title=", JSON.stringify((first.title ?? "").slice(0, 80)));
    process.exit(0);
    return;
  }

  const feed = await parser.parseString(OFFLINE_RSS);
  const first = feed.items?.[0];
  if (!first?.title) {
    console.error("Офлайн-парс не сработал");
    process.exit(1);
  }
  console.log("OK offline title=", JSON.stringify(first.title));
  process.exit(0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
