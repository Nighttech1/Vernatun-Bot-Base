import type { QuizQuestion } from "@prisma/client";

const MAX_EXPLANATION_LEN = 350;

export function parseQuizOptions(json: unknown): string[] | null {
  if (!Array.isArray(json) || json.length !== 4) return null;
  const out: string[] = [];
  for (const x of json) {
    if (typeof x !== "string") return null;
    const t = x.trim();
    if (t.length === 0 || t.length > 100) return null;
    out.push(t);
  }
  return out;
}

export function normalizeQuizRow(q: QuizQuestion): { options: string[] } | null {
  if (q.correctIndex < 0 || q.correctIndex > 3) return null;
  const options = parseQuizOptions(q.optionsJson);
  if (!options) return null;
  return { options };
}

export function trimExplanation(text: string): string {
  const t = text.trim();
  if (t.length <= MAX_EXPLANATION_LEN) return t;
  return `${t.slice(0, MAX_EXPLANATION_LEN - 1)}…`;
}
