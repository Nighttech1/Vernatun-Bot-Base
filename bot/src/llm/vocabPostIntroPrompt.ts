import fs from "node:fs/promises";
import { VOCAB_POST_INTRO_PROMPT_PATH } from "../modules/shared/paths.js";

/** Поднимайте при смене дефолта — на диске подтянется новая база. */
const PROMPT_REVISION = 1;

export type VocabPostIntroPromptState = {
  promptRevision: number;
  systemPrompt: string;
  updatedAt: string | null;
};

/**
 * Правила для ИИ: вводная подпись к альбому карточек слов (модуль 2).
 * Редактируется командами /vocab_intro_prompt*.
 */
export const VOCAB_POST_INTRO_DEFAULT_PROMPT = `Ты копирайтер армянского клуба «Вернатун».
Нужно ОДНО короткое живое предложение на русском — подпись к Telegram-посту с карточкой слов.

ОБЯЗАТЕЛЬНО по смыслу:
- явно скажи, что это лексика / слова / словарик для нашей следующей встречи (можно упомянуть тему);
- пиши от лица ведущих для своих: тепло, задорно, с лёгкой шуткой по теме или маленьким поводом заговорить; обращайся на «вы» во множественном числе;

ЖЁСТКИЕ ЗАПРЕТЫ:
- НЕ пиши даты встреч и календарь: числа вида 12.04, 12/04, 12 апреля, год 2026, «в субботу», «в пятницу 15-го» и т.п.;
- НЕ называй день недели и время встречи;
- БЕЗ списка слов, БЕЗ армянских слов, БЕЗ транскрипций, БЕЗ переводов, БЕЗ нумерации;
- без кавычек вокруг всей фразы;
- без эмодзи-спама (максимум 1 уместный эмодзи);
- длина 12–220 символов.

Пример тона (не копируй дословно): «Ловите слова к нашей чайной встрече — заварим разговор покрепче!»`;

function defaultState(): VocabPostIntroPromptState {
  return {
    promptRevision: PROMPT_REVISION,
    systemPrompt: VOCAB_POST_INTRO_DEFAULT_PROMPT,
    updatedAt: null,
  };
}

async function writeState(state: VocabPostIntroPromptState): Promise<void> {
  const toSave: VocabPostIntroPromptState = {
    ...state,
    promptRevision: PROMPT_REVISION,
  };
  await fs.writeFile(VOCAB_POST_INTRO_PROMPT_PATH, JSON.stringify(toSave, null, 2), "utf8");
}

async function readState(): Promise<VocabPostIntroPromptState> {
  try {
    const raw = await fs.readFile(VOCAB_POST_INTRO_PROMPT_PATH, "utf8");
    const data = JSON.parse(raw) as Partial<VocabPostIntroPromptState>;
    const revision = typeof data.promptRevision === "number" ? data.promptRevision : 0;
    if (revision < PROMPT_REVISION) {
      const migrated = defaultState();
      migrated.updatedAt = data.updatedAt ?? null;
      await writeState(migrated);
      return migrated;
    }
    return {
      promptRevision: PROMPT_REVISION,
      systemPrompt:
        typeof data.systemPrompt === "string" && data.systemPrompt.trim()
          ? data.systemPrompt.trim()
          : VOCAB_POST_INTRO_DEFAULT_PROMPT,
      updatedAt: data.updatedAt ?? null,
    };
  } catch {
    const initial = defaultState();
    await writeState(initial);
    return initial;
  }
}

export async function getVocabPostIntroPrompt(): Promise<string> {
  const s = await readState();
  return s.systemPrompt;
}

export async function getVocabPostIntroPromptSummary(): Promise<{
  systemPrompt: string;
  updatedAt: string | null;
}> {
  const s = await readState();
  return { systemPrompt: s.systemPrompt, updatedAt: s.updatedAt };
}

export async function setVocabPostIntroPrompt(text: string): Promise<void> {
  const state = await readState();
  state.systemPrompt = text.trim().slice(0, 8000);
  state.updatedAt = new Date().toISOString();
  state.promptRevision = PROMPT_REVISION;
  await writeState(state);
}

export async function resetVocabPostIntroPrompt(): Promise<void> {
  await writeState(defaultState());
}
