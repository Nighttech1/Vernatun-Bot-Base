/**
 * Проверка генерации поста в режиме news_smm (News_module): «куда сходить», не копипаста.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { generateClubPost } from "../src/content/generateClubPost.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, "..", "..", ".env") });

const keys = {
  openaiApiKey: process.env.OPENAI_API_KEY?.trim() ?? "",
  polzaApiKey: process.env.POLZA_API_KEY?.trim() ?? "",
};

/** Анонс мероприятия в Москве — проходит строгий фильтр модуля. */
const EVENT_FIXTURE =
  "=== ДАННЫЕ ИЗ RSS ===\n" +
  "URL ленты (RSS): https://culture.test/feed.xml\n" +
  "Название канала: Тестовый афишный канал\n" +
  "Заголовок материала: Армянский джаз на крыше и дегустация вина — 18 апреля\n" +
  "ПЕРВОИСТОЧНИК (ссылка на страницу материала): https://culture.test/events/rooftop-jazz-2026\n" +
  "Дата публикации: 2026-04-01\n\n" +
  "=== ПОЛНЫЙ ТЕКСТ ===\n" +
  "Вечер армянского джаза на открытой крыше в центре Москвы. Сеты от квартета из Еревана, " +
  "винная дегустация от сомелье. Начало 19:00, вход по регистрации на сайте. " +
  "Адрес: Москва, ул. Мясницкая, д. 15, вход с торца, 5 этаж, бар «Ерван». " +
  "Дресс-код smart casual. Возраст 18+.";

const BANNED_IN_OUTPUT = [
  { re: /дудук/i, why: "в черновике нет дудука — типичная галлюцинация" },
  {
    re: /Сеты от квартета из Еревана, винная дегустация от сомелье/,
    why: "дословный фрагмент из черновика (запрет копирования 1 в 1)",
  },
];

async function main() {
  const post = await generateClubPost(keys, EVENT_FIXTURE, {
    temperature: 0.42,
    promptProfile: "news_smm",
  });
  if (post.source !== "llm") {
    console.error(
      "FAIL: ожидался ответ LLM (или материал отфильтрован как SKIP). Проверьте ключи и фильтр.",
      post,
    );
    process.exit(1);
  }
  const t = post.text;
  if (/SKIP_NOT_ACTIONABLE/i.test(t)) {
    console.error("FAIL: модель вернула SKIP для явного мероприятия.");
    process.exit(1);
  }
  for (const { re, why } of BANNED_IN_OUTPUT) {
    if (re.test(t)) {
      console.error(`FAIL: в тексте проблема (${why}).`);
      console.error("--- пост ---\n", t.slice(0, 1400));
      process.exit(1);
    }
  }
  if (!/https:\/\/culture\.test\/events\/rooftop-jazz-2026/i.test(t)) {
    console.error("FAIL: в посте нет полного URL первоисточника из черновика.");
    console.error("--- пост ---\n", t.slice(0, 1200));
    process.exit(1);
  }
  if (!/\?/u.test(t)) {
    console.error("FAIL: нет открытого вопроса в конце (ожидался знак вопроса).");
    process.exit(1);
  }
  if (!/\n\s*\n/.test(t)) {
    console.error("FAIL: текст без разбивки на абзацы (нужны пустые строки между блоками).");
    process.exit(1);
  }
  const preview = t.slice(0, 180).replace(/\s+/g, " ");
  console.log(`OK source=${post.source} provider=${post.provider} preview=${JSON.stringify(preview)}...`);
  process.exit(0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
