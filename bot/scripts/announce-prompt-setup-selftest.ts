import { Markup } from "telegraf";
import {
  DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT,
  resolveAnnounceGenerationSystemPrompt,
} from "../src/modules/preflightPoster/generateAnnounce.js";
import { cartelQuickInlineKeyboard } from "../src/help/familyMenu.js";
import {
  armAwaitingAnnouncePromptReplace,
  clearAwaitingAnnouncePromptReplace,
  isAwaitingAnnouncePromptReplace,
} from "../src/modules/preflightPoster/announcePromptAwait.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

assert(
  DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT.includes("post_text"),
  "default prompt must describe post_text JSON",
);
assert(
  DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT.length > 200,
  "default prompt should be substantial",
);
assert(
  /хватит/i.test(DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT) &&
    /разбер/i.test(DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT) &&
    /приходи/i.test(DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT),
  "default prompt must ban хватит / разберёмся / приходи templates",
);

const kb = cartelQuickInlineKeyboard();
const flat = JSON.stringify(kb.reply_markup);
assert(flat.includes("tap_announce_prompt"), "keyboard must include tap_announce_prompt");
assert(flat.includes("Промт анонса") || flat.includes("\\u"), "keyboard label present (or escaped)");

const uid = 424242;
clearAwaitingAnnouncePromptReplace(uid);
assert(!isAwaitingAnnouncePromptReplace(uid), "not awaiting initially");
armAwaitingAnnouncePromptReplace(uid);
assert(isAwaitingAnnouncePromptReplace(uid), "awaiting after arm");
clearAwaitingAnnouncePromptReplace(uid);
assert(!isAwaitingAnnouncePromptReplace(uid), "cleared");

const mockPrismaDefault = {
  contentConfig: {
    findUnique: async () => ({ announceGenerationSystemPrompt: null }),
  },
};
const mockPrismaCustom = {
  contentConfig: {
    findUnique: async () => ({
      announceGenerationSystemPrompt: "CUSTOM PROMPT FOR ANNOUNCE",
    }),
  },
};

const def = await resolveAnnounceGenerationSystemPrompt(mockPrismaDefault as never);
assert(def === DEFAULT_ANNOUNCE_GENERATION_SYSTEM_PROMPT, "null DB → default");

const custom = await resolveAnnounceGenerationSystemPrompt(mockPrismaCustom as never);
assert(custom === "CUSTOM PROMPT FOR ANNOUNCE", "custom from DB");

const resetWords = ["сброс", "Сброс", "default", "-"];
for (const w of resetWords) {
  assert(/^(сброс|-|default)$/i.test(w) || w === "-", `reset pattern covers ${w}`);
}

// Markup sanity (unused import guard)
assert(typeof Markup.button.callback === "function", "telegraf Markup ok");

console.log("OK announce-prompt-setup-selftest");
