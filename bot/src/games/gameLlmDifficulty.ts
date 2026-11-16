/** Уровень сложности генерации для «100 к 1», виселицы и Джан-квиза (одна настройка в .env). */
export type GameLlmDifficulty = "easy" | "normal" | "hard" | "very_hard";

export function parseGameLlmDifficulty(raw: string | undefined): GameLlmDifficulty {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v || v === "normal" || v === "medium" || v === "средний" || v === "средне" || v === "2") {
    return "normal";
  }
  if (v === "easy" || v === "легко" || v === "лёгко" || v === "1") return "easy";
  if (v === "hard" || v === "сложно" || v === "3") return "hard";
  if (
    v === "very_hard" ||
    v === "veryhard" ||
    v === "4" ||
    v === "очень" ||
    v === "очень сложно" ||
    v === "экстрим"
  ) {
    return "very_hard";
  }
  throw new Error(
    "GAME_LLM_DIFFICULTY: ожидается easy | normal | hard | very_hard (или 1–4, легко / средний / сложно / очень сложно). См. .env в корне репозитория.",
  );
}

/** Короткая подпись для /game*_help. */
export function gameLlmDifficultyShortLabel(d: GameLlmDifficulty): string {
  switch (d) {
    case "easy":
      return "лёгкий (GAME_LLM_DIFFICULTY=easy)";
    case "hard":
      return "сложный (GAME_LLM_DIFFICULTY=hard)";
    case "very_hard":
      return "очень сложный (GAME_LLM_DIFFICULTY=very_hard)";
    default:
      return "средний (GAME_LLM_DIFFICULTY=normal или пусто)";
  }
}

/** Блок в system-prompt для всех игровых генераций. */
export function gameLlmDifficultySystemAppend(d: GameLlmDifficulty): string {
  switch (d) {
    case "easy":
      return (
        "УРОВЕНЬ СЛОЖНОСТИ — ЛЁГКИЙ: широко известные темы; ответы и варианты «на поверхности», без редких имён и дат."
      );
    case "hard":
      return (
        "УРОВЕНЬ СЛОЖНОСТИ — СЛОЖНЫЙ: избегай одних и тех же банальных топов (не циклись на паре «очевидных» слов). " +
          "Для «100 к 1» — менее предсказуемое, но честное ранжирование пяти ответов. " +
          "Для виселицы — слова реже в быту, длина по-прежнему в допустимых рамках. " +
          "Для викторины — все четыре варианта должны выглядеть правдоподобно, без «одного явно лишнего»."
      );
    case "very_hard":
      return (
        "УРОВЕНЬ СЛОЖНОСТИ — ОЧЕНЬ СЛОЖНЫЙ: максимально разнообразные темы и формулировки; избегай штампов и «телефонных» топов. " +
          "Для «100 к 1» — по-настоящему неочевидное, но справедливое ранжирование; не облегчай задачу первым ответом. " +
          "Для виселицы — редкие, но угадываемые при знании культуры слова. " +
          "Для викторины — все четыре варианта равноправно правдоподобны."
      );
    default:
      return (
        "УРОВЕНЬ СЛОЖНОСТИ — СРЕДНИЙ: баланс между доступностью и интересом для русскоязычной аудитории клуба (Армения, культура, быт)."
      );
  }
}

export function hundredToOneTemperature(d: GameLlmDifficulty): number {
  switch (d) {
    case "easy":
      return 0.72;
    case "hard":
      return 0.93;
    case "very_hard":
      return 0.97;
    default:
      return 0.85;
  }
}

export function hangmanTemperature(d: GameLlmDifficulty): number {
  switch (d) {
    case "easy":
      return 0.78;
    case "hard":
      return 0.95;
    case "very_hard":
      return 0.98;
    default:
      return 0.9;
  }
}

export function janQuizTemperature(d: GameLlmDifficulty): number {
  switch (d) {
    case "easy":
      return 0.65;
    case "hard":
      return 0.88;
    case "very_hard":
      return 0.92;
    default:
      return 0.75;
  }
}
