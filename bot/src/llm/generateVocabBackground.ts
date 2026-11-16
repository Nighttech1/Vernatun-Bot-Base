import fs from "node:fs/promises";
import { VOCAB_BG_PROMPT_PATH } from "../modules/shared/paths.js";
import type { AiEnvKeys } from "./keys.js";
import { generateFreeformImageByPrompt, type LessonPosterImageResult } from "./lessonPosterImage.js";
import type { VocabWordEntry } from "../modules/vocabRenderer/vocabWord.js";

/** Поднимайте при смене дефолтного промта — на диске подтянется новая база/варианты. */
const PROMPT_REVISION = 2;

export type VocabBgPromptState = {
  promptRevision: number;
  baseSystemPrompt: string;
  variantIndex: number;
  variants: string[];
  lastUsedAt: string | null;
};

/**
 * Базовый стиль: армянский вайб без навязанных локаций.
 * Сюжет сцены задаётся темой анонса в buildVocabBackgroundPrompt.
 */
const DEFAULT_BASE = `Vertical painterly illustration for the Armenian language club "Vernatun" (Вернатун).

STYLE
- Warm, elegant, culturally respectful; soft illustration (watercolor or refined digital painting).
- Rich but calm colors; phone-wallpaper quality; leave a quiet central area for later text overlay (draw no text yourself).
- Portrait composition.

ARMENIAN UNDERTONE (subtle — never louder than the announce theme)
- Hospitality, apricot-gold light, warm stone and textile textures, mountain air or courtyard intimacy.
- Do NOT default to tourist postcards (Ararat / market / Sevan) unless the theme clearly needs them.

PEOPLE
- Include people in natural poses, medium or wide shot; friendly and respectful.
- Do not fill the frame with a single close-up face.

STRICT NO TEXT
- No letters, numbers, words, signage, captions, watermarks, logos, chalkboard writing, book text, or UI labels.
- Blank boards and books only.`;

/** Только свет/настроение — не подменяют сюжет темы анонса. */
const DEFAULT_VARIANTS = [
  "Soft morning light, airy and hopeful",
  "Golden-hour warmth, gentle long shadows",
  "Cozy indoor glow, intimate atmosphere",
  "Crisp clear day, open airy space",
  "Quiet evening lantern warmth",
  "Fresh spring palette, light blossom accents",
  "Deep autumn warmth, soft earth tones",
  "Painterly soft-focus, dreamy calm",
];

function defaultState(): VocabBgPromptState {
  return {
    promptRevision: PROMPT_REVISION,
    baseSystemPrompt: DEFAULT_BASE,
    variantIndex: 0,
    variants: [...DEFAULT_VARIANTS],
    lastUsedAt: null,
  };
}

async function readState(): Promise<VocabBgPromptState> {
  try {
    const raw = await fs.readFile(VOCAB_BG_PROMPT_PATH, "utf8");
    const data = JSON.parse(raw) as Partial<VocabBgPromptState>;
    const revision = typeof data.promptRevision === "number" ? data.promptRevision : 0;

    /** Старая ревизия на диске — подтянуть очищенный промт (тема анонса важнее клише). */
    if (revision < PROMPT_REVISION) {
      const migrated = defaultState();
      migrated.variantIndex =
        typeof data.variantIndex === "number" && data.variantIndex >= 0 ? data.variantIndex % DEFAULT_VARIANTS.length : 0;
      migrated.lastUsedAt = data.lastUsedAt ?? null;
      await writeState(migrated);
      return migrated;
    }

    return {
      promptRevision: PROMPT_REVISION,
      baseSystemPrompt:
        typeof data.baseSystemPrompt === "string" && data.baseSystemPrompt.trim()
          ? data.baseSystemPrompt.trim()
          : DEFAULT_BASE,
      variantIndex: typeof data.variantIndex === "number" ? data.variantIndex : 0,
      variants:
        Array.isArray(data.variants) && data.variants.length > 0
          ? data.variants.map(String)
          : [...DEFAULT_VARIANTS],
      lastUsedAt: data.lastUsedAt ?? null,
    };
  } catch {
    const initial = defaultState();
    await fs.writeFile(VOCAB_BG_PROMPT_PATH, JSON.stringify(initial, null, 2), "utf8");
    return initial;
  }
}

async function writeState(state: VocabBgPromptState): Promise<void> {
  const toSave: VocabBgPromptState = {
    ...state,
    promptRevision: PROMPT_REVISION,
  };
  await fs.writeFile(VOCAB_BG_PROMPT_PATH, JSON.stringify(toSave, null, 2), "utf8");
}

export async function getCurrentSceneVariant(): Promise<{ state: VocabBgPromptState; variant: string }> {
  const state = await readState();
  const idx = ((state.variantIndex % state.variants.length) + state.variants.length) % state.variants.length;
  return { state, variant: state.variants[idx]! };
}

export async function advanceSceneVariantAfterSuccess(): Promise<void> {
  const state = await readState();
  state.variantIndex = (state.variantIndex + 1) % state.variants.length;
  state.lastUsedAt = new Date().toISOString();
  await writeState(state);
}

export function buildVocabBackgroundPrompt(params: {
  baseSystemPrompt: string;
  sceneVariant: string;
  topicTitle: string;
  words: VocabWordEntry[];
}): string {
  const wordDetails = params.words
    .map((w) => {
      const rus = w.russian_translation.trim();
      return rus ? `${w.armenian_word} (${rus})` : w.armenian_word;
    })
    .join(", ");

  return `${params.baseSystemPrompt}

ANNOUNCE THEME (highest priority — invent the whole scene from this)
Club meeting / lesson theme: "${params.topicTitle}"
The image MUST clearly depict THIS theme as the main subject and story.
Armenian undertone supports the mood; it must not replace the theme with a generic Armenia postcard.

Vocabulary context (props / atmosphere only — NEVER write these words on the image): ${wordDetails}

Do NOT draw an unrelated stock scene (random market, Ararat, Sevan, café) if it does not match the announce theme.

MOOD / LIGHTING ONLY (secondary — do not change the subject): ${params.sceneVariant}

STRICT NO-TEXT RULE: zero readable or decorative letters, numbers, words, handwriting, chalkboard scribbles, book text, street signs, or UI labels. Blank boards and books only.

Generate ONLY the background artwork.`;
}

const NO_TEXT_TAIL =
  "\n\nSTRICT NO TEXT: no letters, numbers, words, signage, captions, watermarks, logos, chalkboard writing, or book text anywhere.";

/** Склеивает промт от ИИ (под тему) с правилами стиля и настроением. */
export function composeThemeImagePrompt(params: {
  aiImagePrompt: string;
  styleRules: string;
  sceneVariant: string;
}): string {
  const scene = params.aiImagePrompt.trim();
  const style = params.styleRules.trim().slice(0, 2500);
  const mood = params.sceneVariant.trim();
  return (
    `${scene}\n\n` +
    `STYLE RULES FROM CLUB (follow):\n${style}\n\n` +
    `MOOD / LIGHTING ONLY (do not change the subject): ${mood}` +
    NO_TEXT_TAIL
  ).slice(0, 12_000);
}

export async function generateVocabBackgroundImage(
  keys: AiEnvKeys,
  topicTitle: string,
  words: VocabWordEntry[],
  opts?: { aiImagePrompt?: string | null },
): Promise<LessonPosterImageResult> {
  const { state, variant } = await getCurrentSceneVariant();
  const aiPrompt = opts?.aiImagePrompt?.trim();
  const prompt =
    aiPrompt && aiPrompt.length >= 80
      ? composeThemeImagePrompt({
          aiImagePrompt: aiPrompt,
          styleRules: state.baseSystemPrompt,
          sceneVariant: variant,
        })
      : buildVocabBackgroundPrompt({
          baseSystemPrompt: state.baseSystemPrompt,
          sceneVariant: variant,
          topicTitle,
          words,
        });

  /**
   * Polza стабильнее отвечает на 9:16; итоговую карточку всё равно режем в JPEG 4:5 (1080×1350).
   * Запрос 4:5 у Polza давал обрыв HTTP по таймауту («The operation was aborted due to timeout»).
   */
  const result = await generateFreeformImageByPrompt(keys, prompt, { aspectRatio: "9:16" });
  if (result.ok) {
    await advanceSceneVariantAfterSuccess();
  }
  return result;
}

export async function readVocabBgPromptState(): Promise<VocabBgPromptState> {
  return readState();
}

export async function getVocabBgPromptSummary(): Promise<{
  baseSystemPrompt: string;
  sceneVariant: string;
  variantIndex: number;
  variantsCount: number;
  lastUsedAt: string | null;
}> {
  const { state, variant } = await getCurrentSceneVariant();
  return {
    baseSystemPrompt: state.baseSystemPrompt,
    sceneVariant: variant,
    variantIndex: state.variantIndex,
    variantsCount: state.variants.length,
    lastUsedAt: state.lastUsedAt,
  };
}

export async function setVocabBgBasePrompt(text: string): Promise<void> {
  const state = await readState();
  state.baseSystemPrompt = text.trim().slice(0, 12000);
  state.promptRevision = PROMPT_REVISION;
  await writeState(state);
}

export async function resetVocabBgBasePrompt(): Promise<void> {
  const prev = await readState().catch(() => null);
  const next = defaultState();
  if (prev) {
    next.variantIndex = prev.variantIndex % DEFAULT_VARIANTS.length;
    next.lastUsedAt = prev.lastUsedAt;
  }
  await writeState(next);
}

export { DEFAULT_BASE as VOCAB_BG_DEFAULT_BASE_PROMPT, DEFAULT_VARIANTS as VOCAB_BG_DEFAULT_VARIANTS };
