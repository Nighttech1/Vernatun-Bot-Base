import {
  findBotCommandSlashIndex,
  textMayContainBotCommand,
} from "../src/telegram/normalizeLeadingBotCommandEntity.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const addressBrief =
  "суббота 13 июня 16:00, SunVolley ул. Радио 23/9, играем в волейбол, фон 9";

assert(!textMayContainBotCommand(addressBrief), "23/9 must not look like bot command");
assert(findBotCommandSlashIndex(addressBrief) === -1, "no slash index in address");

assert(textMayContainBotCommand("/draft_post"), "real command at start");
assert(textMayContainBotCommand("  /help"), "real command after spaces");
assert(!textMayContainBotCommand("/9 only digits"), "/9 is not a bot command name");

console.log("OK normalize-bot-command:selftest");
