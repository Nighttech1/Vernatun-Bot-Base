import {
  buildQuestion1Payload,
  buildQuestion2Payload,
  buildQuestion3Payload,
  isCorrectKnowledgeAnswer,
  parseFactsMarkdown,
  parseWordsMarkdown,
} from "../src/knowledge/knowledgeMemory.ts";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

function testParsing(): void {
  const words = parseWordsMarkdown(`
# header
- բարեւ — привет
* շնորհակալություն - спасибо
invalid line
`);
  assert(words.length === 2, "words parsing count");
  assert(words[0]?.hy === "բարեւ", "first hy word");
  assert(words[1]?.ru === "спасибо", "second ru word");

  const facts = parseFactsMarkdown(`
# facts
- Факт 1
Факт 2
`);
  assert(facts.length === 2, "facts parsing count");
}

function testPayloads(): void {
  const p1 = buildQuestion1Payload({ hy: "բարեւ", ru: "привет, здравствуй" });
  assert(p1.prompt.includes("Переведите с армянского"), "q1 prompt");
  assert(p1.answers.includes("привет"), "q1 answers");

  const p2 = buildQuestion2Payload({ hy: "շնորհակալություն", ru: "спасибо" });
  assert(p2.prompt.includes("Переведите с русского"), "q2 prompt");
  assert(p2.answers.includes("շնորհակալություն"), "q2 answers");

  const p3 = buildQuestion3Payload("Столица Армении — Ереван.");
  assert(p3.prompt.includes("question 3"), "q3 prompt");
  assert(!p3.prompt.includes("Столица Армении — Ереван."), "q3 should not repeat raw fact as-is");
  assert(p3.answers.includes("ереван"), "q3 expected answer");
}

function testAnswerValidationAndSingleWinner(): void {
  const expected = ["привет", "здравствуй"];
  assert(isCorrectKnowledgeAnswer("Привет!", expected), "normalize correct answer");
  assert(!isCorrectKnowledgeAnswer("пока", expected), "wrong answer");

  const state = { closed: false };
  let winners = 0;
  const submit = (answer: string): string => {
    if (state.closed) return "closed";
    if (!isCorrectKnowledgeAnswer(answer, expected)) return "wrong";
    state.closed = true;
    winners += 1;
    return "correct";
  };

  assert(submit("не то") === "wrong", "first wrong answer");
  assert(submit("здравствуй") === "correct", "first correct answer");
  assert(submit("привет") === "closed", "question closed after winner");
  assert(winners === 1, "single winner");
}

function main(): void {
  testParsing();
  testPayloads();
  testAnswerValidationAndSingleWinner();
  console.log("OK knowledge-selftest");
}

main();
