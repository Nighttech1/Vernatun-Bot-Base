/**
 * Нечёткое сравнение ответов для «100 к одному» (кириллица, опечатки).
 */

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const row = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = row[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + cost);
      prev = tmp;
    }
  }
  return row[n]!;
}

export function normalizeAnswerGuess(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKC")
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function fuzzyMatchesGuess(guess: string, answer: string): boolean {
  const g = normalizeAnswerGuess(guess);
  const a = normalizeAnswerGuess(answer);
  if (!g || !a) return false;
  if (g === a) return true;
  if (a.length >= 3 && (a.includes(g) || g.includes(a))) return true;
  const maxDist = Math.max(1, Math.floor(a.length * 0.35));
  return levenshtein(g, a) <= maxDist;
}

export function findMatchingAnswerIndex(guess: string, answers: readonly string[]): number {
  for (let i = 0; i < answers.length; i++) {
    if (!answers[i]) continue;
    if (fuzzyMatchesGuess(guess, answers[i]!)) return i;
  }
  return -1;
}
