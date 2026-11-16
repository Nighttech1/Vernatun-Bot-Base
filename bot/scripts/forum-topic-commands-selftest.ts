/**
 * Локальная проверка парсера forum-topic-commands.txt (без Telegram).
 */
import assert from "node:assert/strict";
import {
  allowedCommandsForTopicTitle,
  forumTopicGateShouldApply,
  normalizeTopicTitle,
  parseForumTopicCommandsFile,
} from "../src/telegram/forumTopicCommandsConfig.js";

function run(): void {
  const cfg = parseForumTopicCommandsFile(`
# коммент
[Тема А]
stats , top

[Тема Б]
/dbcheck
`);

  assert.ok(forumTopicGateShouldApply(cfg));
  assert.ok(allowedCommandsForTopicTitle(cfg, "тема а")?.has("stats"));
  assert.ok(allowedCommandsForTopicTitle(cfg, "ТЕМА А")?.has("top"));
  assert.ok(allowedCommandsForTopicTitle(cfg, "тема б")?.has("dbcheck"));
  assert.equal(normalizeTopicTitle("  Ab  cd  "), "ab cd");

  const empty = parseForumTopicCommandsFile("# только комментарии\n");
  assert.ok(!forumTopicGateShouldApply(empty));

  console.log("forum-topic-commands-selftest: OK");
}

run();
