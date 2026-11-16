import path from "node:path";
import { fileURLToPath } from "node:url";

const botRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export const BOT_ROOT_DIR = botRoot;
export const DATA_DIR = path.join(botRoot, "data");
export const WORDS_CSV_PATH = path.join(DATA_DIR, "words.csv");
export const BACKGROUNDS_CSV_PATH = path.join(DATA_DIR, "backgrounds.csv");
export const VOCAB_SOURCES_DIR = path.join(DATA_DIR, "vocab_sources");
export const VOCAB_INDEX_PATH = path.join(DATA_DIR, "vocab_index.json");
export const VOCAB_BG_PROMPT_PATH = path.join(DATA_DIR, "vocab_bg_prompt.json");
export const VOCAB_POST_INTRO_PROMPT_PATH = path.join(DATA_DIR, "vocab_post_intro_prompt.json");
export const ASSETS_DIR = path.join(botRoot, "assets");
export const ASSETS_BG_MOD1 = path.join(ASSETS_DIR, "backgrounds_mod1");
export const ASSETS_BG_MOD2 = path.join(ASSETS_DIR, "backgrounds_mod2");
export const ASSETS_TEMPLATES = path.join(ASSETS_DIR, "templates");
export const ASSETS_FONTS = path.join(ASSETS_DIR, "fonts");
