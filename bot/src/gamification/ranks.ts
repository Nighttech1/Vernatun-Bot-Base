/**
 * Часть 12 плана: 30 званий по порогам драм (xp).
 * Таблицу править вместе с корневым файлом **`Zvania`** в репозитории (один источник правды по смыслу).
 *
 * Полное название — поле `title` (единственный «официальный» текст звания в боте).
 * Подпись администратора в Telegram: лимит 16 символов; все `title` подобраны так,
 * чтобы помещаться целиком (без обрезки) — см. проверку в `assertRanksValid`.
 */
export type RankRow = {
  tier: number;
  category: string;
  /** Полное название для /stats и подписи в Telegram (≤16 символов без эмодзи) */
  title: string;
  minDrams: number;
};

/** Лимит Bot API: setChatMemberTag / setChatAdministratorCustomTitle. */
export const TELEGRAM_MEMBER_TAG_MAX = 16;

/** @deprecated используйте TELEGRAM_MEMBER_TAG_MAX */
export const TELEGRAM_ADMIN_CUSTOM_TITLE_MAX = TELEGRAM_MEMBER_TAG_MAX;

/**
 * Подпись звания рядом с именем в группе: те же символы, что в `title`, без эмодзи,
 * до лимита Telegram (для текущей таблицы званий обрезка не нужна).
 */
export function telegramRankBadgeFromTitle(title: string): string {
  const noEmoji = title.replace(/\p{Extended_Pictographic}/gu, "").trim();
  const g = [...noEmoji];
  return g.slice(0, TELEGRAM_MEMBER_TAG_MAX).join("");
}

export const RANKS: readonly RankRow[] = [
  { tier: 1, category: "🍏 Понаехавшие", title: "Зашел на кофе", minDrams: 0 },
  { tier: 2, category: "🍏 Понаехавшие", title: "Учит алфавит", minDrams: 100 },
  { tier: 3, category: "🍏 Понаехавшие", title: "Знает слово Айо", minDrams: 200 },
  { tier: 4, category: "🍏 Понаехавшие", title: "Фанат Женгялова", minDrams: 500 },
  { tier: 5, category: "🍏 Понаехавшие", title: "Свой на районе", minDrams: 1000 },
  { tier: 6, category: "🚖 Местные", title: "Гид по долме", minDrams: 1600 },
  { tier: 7, category: "🚖 Местные", title: "Мастер нард", minDrams: 2400 },
  { tier: 8, category: "🚖 Местные", title: "Брат за брата", minDrams: 3400 },
  { tier: 9, category: "🚖 Местные", title: "Эстет бастурмы", minDrams: 5000 },
  { tier: 10, category: "🚖 Местные", title: "Свой в Вернатуне", minDrams: 7000 },
  { tier: 11, category: "🍢 Свои люди", title: "Душа застолья", minDrams: 10000 },
  { tier: 12, category: "🍢 Свои люди", title: "Шеф-повар хаша", minDrams: 14000 },
  { tier: 13, category: "🍢 Свои люди", title: "Тамада на час", minDrams: 18000 },
  { tier: 14, category: "🍢 Свои люди", title: "Знаток опозданий", minDrams: 24000 },
  { tier: 15, category: "🍢 Свои люди", title: "Король подушек", minDrams: 30000 },
  { tier: 16, category: "💼 Уважаемые", title: "Суетолог-стажер", minDrams: 36000 },
  { tier: 17, category: "💼 Уважаемые", title: "Уверенный темщик", minDrams: 44000 },
  { tier: 18, category: "💼 Уважаемые", title: "Крипто-армянин", minDrams: 54000 },
  { tier: 19, category: "💼 Уважаемые", title: "Инвестор в лаваш", minDrams: 64000 },
  { tier: 20, category: "💼 Уважаемые", title: "Директор мангала", minDrams: 80000 },
  { tier: 21, category: "💎 Элита", title: "Решала Кентрона", minDrams: 100000 },
  { tier: 22, category: "💎 Элита", title: "Владелец рынка", minDrams: 130000 },
  { tier: 23, category: "💎 Элита", title: "Теневой мэр", minDrams: 160000 },
  { tier: 24, category: "💎 Элита", title: "Спонсор движа", minDrams: 200000 },
  { tier: 25, category: "💎 Элита", title: "Министр шашлыка", minDrams: 250000 },
  { tier: 26, category: "👑 Легенды", title: "На черном гелике", minDrams: 300000 },
  { tier: 27, category: "👑 Легенды", title: "Золотой шампур", minDrams: 400000 },
  { tier: 28, category: "👑 Легенды", title: "Армянский шейх", minDrams: 500000 },
  { tier: 29, category: "👑 Легенды", title: "Консильери семьи", minDrams: 700000 },
  { tier: 30, category: "👑 Легенды", title: "Крёстный отец", minDrams: 1000000 },
] as const;

function assertRanksValid(): void {
  let prev = -1;
  for (const r of RANKS) {
    if (r.minDrams < prev) throw new Error(`ranks: пороги не возрастают на tier ${r.tier}`);
    prev = r.minDrams;
    if (!r.title.trim()) throw new Error(`ranks: пустой title на tier ${r.tier}`);
    const noEmoji = r.title.replace(/\p{Extended_Pictographic}/gu, "").trim();
    const badge = telegramRankBadgeFromTitle(r.title);
    if (!badge.length) throw new Error(`ranks: пустой badge на tier ${r.tier}`);
    if ([...noEmoji].length > TELEGRAM_MEMBER_TAG_MAX) {
      throw new Error(
        `ranks: название звания длиннее ${TELEGRAM_MEMBER_TAG_MAX} символов на tier ${r.tier} (len=${[...noEmoji].length})`,
      );
    }
    if (badge !== noEmoji) {
      throw new Error(`ranks: badge должен совпадать с полным названием на tier ${r.tier} (ожидали целиком в лимит Telegram)`);
    }
  }
  if (RANKS.length !== 30 || RANKS[0]!.tier !== 1 || RANKS[29]!.tier !== 30) {
    throw new Error("ranks: ожидается 30 уровней 1..30");
  }
}

assertRanksValid();

/** Текущий ранг 1..30 по количеству драм (xp). */
export function rankTierFromDrams(drams: number): number {
  let tier = 1;
  for (const r of RANKS) {
    if (drams >= r.minDrams) tier = r.tier;
  }
  return tier;
}

export function rankRowForTier(tier: number): RankRow {
  const row = RANKS.find((r) => r.tier === tier);
  if (!row) return RANKS[0]!;
  return row;
}

export function rankRowForDrams(drams: number): RankRow {
  return rankRowForTier(rankTierFromDrams(drams));
}

export function nextRankRow(currentTier: number): RankRow | null {
  return RANKS.find((r) => r.tier === currentTier + 1) ?? null;
}

/** Доля пути к следующему званию 0..1; на максимальном уровне 1. */
export function rankProgressFraction(drams: number): { current: RankRow; next: RankRow | null; fraction: number } {
  const current = rankRowForDrams(drams);
  const next = nextRankRow(current.tier);
  if (!next) {
    return { current, next: null, fraction: 1 };
  }
  const span = next.minDrams - current.minDrams;
  if (span <= 0) return { current, next, fraction: 1 };
  const fraction = Math.max(0, Math.min(1, (drams - current.minDrams) / span));
  return { current, next, fraction };
}

/** Текстовый прогресс-бар из `width` блоков Unicode. */
export function formatProgressBar(fraction: number, width = 10): string {
  const f = Math.max(0, Math.min(1, fraction));
  const filled = Math.round(f * width);
  const empty = width - filled;
  return `${"▓".repeat(filled)}${"░".repeat(empty)} ${Math.round(f * 100)}%`;
}
